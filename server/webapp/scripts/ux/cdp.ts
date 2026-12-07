// A small Chrome DevTools Protocol driver: launch headless Chrome, open pages, click, type and read.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME = process.env.UX_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CALL_TIMEOUT_MS = 30_000;

type Json = Record<string, unknown>;
type Listener = (params: Json, sessionId?: string) => void;

class Connection {
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void; method: string }>();
  private listeners = new Map<string, Set<Listener>>();

  constructor(private ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: Json; error?: { message: string }; method?: string; params?: Json; sessionId?: string };
      if (msg.id !== undefined) {
        const call = this.pending.get(msg.id);
        if (!call) return;
        this.pending.delete(msg.id);
        if (msg.error) call.reject(new Error(`${call.method}: ${msg.error.message}`));
        else call.resolve(msg.result ?? {});
        return;
      }
      if (msg.method) for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params ?? {}, msg.sessionId);
    });
  }

  send(method: string, params: Json = {}, sessionId?: string): Promise<Json> {
    const id = this.nextId++;
    const timer = setTimeout(() => {
      const call = this.pending.get(id);
      if (!call) return;
      this.pending.delete(id);
      call.reject(new Error(`${method}: timed out after ${CALL_TIMEOUT_MS} ms`));
    }, CALL_TIMEOUT_MS);
    return new Promise<Json>((resolve, reject) => {
      this.pending.set(id, {
        method,
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  on(method: string, fn: Listener): () => void {
    const set = this.listeners.get(method) ?? new Set<Listener>();
    set.add(fn);
    this.listeners.set(method, set);
    return () => set.delete(fn);
  }

  close() {
    this.ws.close();
  }
}

export class Browser {
  private constructor(private proc: ReturnType<typeof Bun.spawn>, private profile: string, readonly conn: Connection) {}

  static async launch(): Promise<Browser> {
    const profile = mkdtempSync(join(tmpdir(), "ux-score-chrome-"));
    const proc = Bun.spawn([
      CHROME,
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--hide-scrollbars",
      "--force-color-profile=srgb",
      "--font-render-hinting=none",
      "--lang=en-IN",
      "about:blank",
    ], { stdout: "ignore", stderr: "ignore" });
    const portFile = join(profile, "DevToolsActivePort");
    const deadline = Date.now() + 15_000;
    let wsPath = "";
    let port = "";
    while (Date.now() < deadline) {
      try {
        const [p, path] = readFileSync(portFile, "utf8").trim().split("\n");
        if (p && path) { port = p; wsPath = path; break; }
      } catch { /* Chrome has not written the port yet. */ }
      await Bun.sleep(50);
    }
    if (!wsPath) throw new Error("chrome did not start: no DevToolsActivePort");
    const ws = new WebSocket(`ws://127.0.0.1:${port}${wsPath}`);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("chrome websocket failed")), { once: true });
    });
    return new Browser(proc, profile, new Connection(ws));
  }

  async newPage(): Promise<Page> {
    const { targetId } = (await this.conn.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
    const { sessionId } = (await this.conn.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    const page = new Page(this.conn, sessionId, targetId);
    await page.init();
    return page;
  }

  async close() {
    try { await this.conn.send("Browser.close"); } catch { /* Already gone. */ }
    this.conn.close();
    this.proc.kill();
    await this.proc.exited;
    rmSync(this.profile, { recursive: true, force: true });
  }
}

export interface Viewport { name: string; width: number; height: number; dpr: number; mobile: boolean }
export type Theme = "light" | "dark";

/** What a locator matches: a role family and an accessible name, exact or by pattern. */
export interface Locator { role?: "button" | "link" | "textbox" | "tab" | "option" | "menuitem" | "checkbox" | "combobox" | "row" | "dialog" | "any"; name: string | RegExp; within?: string; nth?: number }

export class Page {
  private inflight = new Set<string>();
  private lastNetwork = Date.now();
  clicks = 0;
  keys = 0;

  constructor(private conn: Connection, private sessionId: string, readonly targetId: string) {}

  async init() {
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    await this.send("Network.enable");
    await this.send("DOM.enable");
    const own = (fn: (p: Json) => void): Listener => (p, sid) => { if (sid === this.sessionId) fn(p); };
    this.conn.on("Network.requestWillBeSent", own((p) => { this.inflight.add(String(p.requestId)); this.lastNetwork = Date.now(); }));
    const done = own((p) => { this.inflight.delete(String(p.requestId)); this.lastNetwork = Date.now(); });
    this.conn.on("Network.loadingFinished", done);
    this.conn.on("Network.loadingFailed", done);
    this.conn.on("Runtime.exceptionThrown", own((p) => console.error("page exception:", JSON.stringify(p).slice(0, 400))));
  }

  send(method: string, params: Json = {}) {
    return this.conn.send(method, params, this.sessionId);
  }

  async addInitScript(source: string) {
    await this.send("Page.addScriptToEvaluateOnNewDocument", { source });
  }

  async setViewport(v: Viewport) {
    await this.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: v.mobile });
    await this.send("Emulation.setTouchEmulationEnabled", v.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  }

  async setTheme(theme: Theme) {
    await this.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "no-preference" }] });
  }

  async goto(url: string) {
    const loaded = new Promise<void>((resolve) => {
      const off = this.conn.on("Page.loadEventFired", (_p, sid) => { if (sid === this.sessionId) { off(); resolve(); } });
    });
    await this.send("Page.navigate", { url });
    await Promise.race([loaded, Bun.sleep(15_000)]);
    await this.settle();
  }

  /** Waits until the network has been quiet for a moment and two frames have painted. */
  async settle(quietMs = 400, maxMs = 10_000) {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      if (this.inflight.size === 0 && Date.now() - this.lastNetwork >= quietMs) break;
      await Bun.sleep(25);
    }
    await this.eval("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = (await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })) as {
      result: { value?: T }; exceptionDetails?: { exception?: { description?: string }; text?: string };
    };
    if (res.exceptionDetails) throw new Error(`eval failed: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
    return res.result.value as T;
  }

  async waitFor(expression: string, what: string, timeoutMs = 10_000) {
    if (process.env.UX_DEBUG) console.error(`${Math.round(performance.now())} wait ${what}`);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.eval<boolean>(`Boolean(${expression})`).catch(() => false)) return;
      await Bun.sleep(50);
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  private spec(loc: Locator): string {
    return JSON.stringify({ role: loc.role ?? "any", name: typeof loc.name === "string" ? loc.name : null, pattern: loc.name instanceof RegExp ? loc.name.source : null, flags: loc.name instanceof RegExp ? loc.name.flags : "", within: loc.within ?? null, nth: loc.nth ?? 0 });
  }

  /** Returns the centre of the element a locator matches, or null. */
  async locate(loc: Locator): Promise<{ x: number; y: number } | null> {
    return this.eval(`window.__ux.locate(${this.spec(loc)})`);
  }

  async valueOf(loc: Locator): Promise<string | null> {
    return this.eval(`window.__ux.valueOf(${this.spec(loc)})`);
  }

  async waitForLocator(loc: Locator, timeoutMs = 10_000): Promise<{ x: number; y: number }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const at = await this.locate(loc);
      if (at) return at;
      await Bun.sleep(50);
    }
    throw new Error(`no element for ${loc.role ?? "any"} "${String(loc.name)}"`);
  }

  async click(loc: Locator, timeoutMs?: number) {
    if (process.env.UX_DEBUG) console.error(`${Math.round(performance.now())} click ${String(loc.name)}`);
    const at = await this.waitForLocator(loc, timeoutMs);
    await this.clickAt(at.x, at.y);
  }

  async clickAt(x: number, y: number) {
    this.clicks++;
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  /** Types into the focused element. One call counts as one entry, however long the text. */
  async type(text: string) {
    this.keys++;
    await this.send("Input.insertText", { text });
  }

  async press(key: "Enter" | "Escape" | "Tab" | "Backspace") {
    this.keys++;
    const codes = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8 } as const;
    const base = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key] };
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, ...(key === "Enter" ? { text: "\r" } : {}) });
    if (key === "Enter") await this.send("Input.dispatchKeyEvent", { type: "char", ...base, text: "\r" });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  async selectAll() {
    await this.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4, commands: ["selectAll"] });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 4 });
  }

  async setFiles(selector: string, files: string[]) {
    const { root } = (await this.send("DOM.getDocument", { depth: -1, pierce: true })) as { root: { nodeId: number } };
    const { nodeId } = (await this.send("DOM.querySelector", { nodeId: root.nodeId, selector })) as { nodeId: number };
    if (!nodeId) throw new Error(`no file input for ${selector}`);
    await this.send("DOM.setFileInputFiles", { nodeId, files });
  }

  async screenshot(path: string) {
    await this.eval(`(() => { const s = document.createElement('style'); s.id = '__ux-caret'; s.textContent = '*{caret-color:transparent!important}'; document.head.append(s); })()`);
    const { data } = (await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false })) as { data: string };
    await this.eval(`document.getElementById('__ux-caret')?.remove()`);
    writeFileSync(path, Buffer.from(data, "base64"));
  }

  resetCounts() {
    this.clicks = 0;
    this.keys = 0;
  }
}
