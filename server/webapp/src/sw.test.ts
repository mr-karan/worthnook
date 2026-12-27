// @vitest-environment node
import { createHash } from "node:crypto";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const PAGE = '<!doctype html><script type="module" src="/app/assets/index-new.js"></script>';
const CODE = Array.from({ length: 40 }, (_, n) => `assets/${n ? `page${n}` : "index"}-new.js`);

let server: Server;
let origin: string;
let handlers: Record<string, (event: unknown) => void>;
let saved: Map<string, Response>;
/** What the server sends instead of the right file. */
let answers: Record<string, (res: ServerResponse) => void>;
let asked: string[];
let open: number, most: number;

const sha256 = (text: string) => `sha256-${createHash("sha256").update(text).digest("base64")}`;
const contentOf = (url: string) => (url === "index.html" ? PAGE : `// ${url}`);

beforeEach(async () => {
  answers = {}; asked = []; saved = new Map(); open = most = 0;
  server = createServer((req, res) => {
    const file = req.url!.slice("/app/".length);
    asked.push(file);
    most = Math.max(most, ++open);
    setTimeout(() => { open--; answers[file] ? answers[file](res) : res.end(contentOf(file)); }, 5);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
});

/** Refuses a file that does not match the request's checksum, as a browser does. Bun ignores checksums. */
function stubChecksums() {
  const checksums = new Map<string, string>();
  const send = fetch;
  vi.stubGlobal("Request", class extends Request {
    constructor(input: string | Request, init?: RequestInit) {
      super(input, { ...init, integrity: "" });
      if (init?.integrity) checksums.set(this.url, init.integrity);
    }
  });
  vi.stubGlobal("fetch", async (request: Request) => {
    const response = await send(request);
    const checksum = checksums.get(request.url);
    if (checksum && response.ok && sha256(await response.clone().text()) !== checksum) throw new TypeError("Failed to fetch");
    return response;
  });
}

/** Starts the worker as a browser does for an update, and waits for its install. */
async function install({ put = async () => {} }: { put?: (url: string) => Promise<void> } = {}) {
  handlers = {};
  const cache = {
    match: async (key: Request | string) => saved.get(typeof key === "string" ? key : key.url)?.clone(),
    put: async (key: Request | string, response: Response) => {
      const url = typeof key === "string" ? key : key.url;
      const body = await response.arrayBuffer();
      await put(url);
      saved.set(url, new Response(body));
    },
  };
  stubChecksums();
  vi.stubEnv("NODE_ENV", "production"); // Workbox as it ships, without its development checks.
  vi.stubGlobal("FetchEvent", class {});
  vi.stubGlobal("location", new URL(`${origin}/app/sw.js`));
  vi.stubGlobal("registration", { scope: `${origin}/app/` });
  vi.stubGlobal("caches", { open: async () => cache, match: cache.match });
  vi.stubGlobal("self", Object.assign(globalThis, {
    __WB_MANIFEST: [
      { url: "index.html", revision: "new" },
      ...CODE.map((url) => ({ url, revision: null, integrity: sha256(contentOf(url)) })),
    ],
    importScripts: vi.fn(),
    skipWaiting: vi.fn(async () => {}),
    addEventListener: (type: string, handler: (event: unknown) => void) => { handlers[type] = handler; },
  }));
  vi.resetModules();
  await import("./sw");
  // As in a browser, one failure among the things it waits for fails the install.
  const waits: Promise<unknown>[] = [];
  handlers.install!({ type: "install", waitUntil: (work: Promise<unknown>) => { waits.push(work); work.catch(() => {}); } });
  await waits[0];
  await Promise.all(waits);
}

test("an update saves its files side by side", async () => {
  await install();
  expect(saved.size).toBe(CODE.length + 1);
  expect(most).toBeGreaterThanOrEqual(8);
});

test.each<[string, string, (res: ServerResponse) => void]>([
  ["is missing", CODE[7]!, (res) => { res.statusCode = 404; res.end("no"); }],
  ["is cut off", CODE[7]!, (res) => { res.writeHead(200, { "content-length": 9999 }); res.write("//"); setTimeout(() => res.destroy(), 5); }],
  ["is another file", CODE[7]!, (res) => res.end("<!doctype html>Sign in to this network")],
  ["is the page of another version", "index.html", (res) => res.end(PAGE.replace("index-new", "index-old"))],
])("an update does not start when a file %s, and the next visit fetches only that one", async (_what, file, answer) => {
  answers[file] = answer;
  await expect(install()).rejects.toThrow();
  expect(saved.size).toBe(CODE.length);

  answers = {}; asked = [];
  await install();
  expect(asked).toEqual([file]);
  expect(saved.size).toBe(CODE.length + 1);
});

test("an update does not start when the device is full", async () => {
  await expect(install({ put: async (url) => { if (url.includes("page9-")) throw new DOMException("full", "QuotaExceededError"); } })).rejects.toThrow("full");
});

test("a proxy may add to index.html", async () => {
  answers["index.html"] = (res) => res.end(PAGE + "<script>added()</script>");
  await install();
  expect(saved.size).toBe(CODE.length + 1);
});
