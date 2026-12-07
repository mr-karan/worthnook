// Injected into every page before the app loads. Exposes window.__ux for the scorer.
(() => {
  const shifts = [];
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const source = entry.sources?.[0]?.node;
        shifts.push({
          value: entry.value,
          hadRecentInput: entry.hadRecentInput,
          t: entry.startTime,
          source: source instanceof Element ? describe(source) : source?.parentElement ? describe(source.parentElement) : null,
        });
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch {
    // Layout Instability API is missing; the scorer reports zero shifts.
  }

  function describe(el) {
    const id = el.id ? `#${el.id}` : "";
    const slot = el.getAttribute("data-slot") ? `[data-slot=${el.getAttribute("data-slot")}]` : "";
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    return `${el.tagName.toLowerCase()}${id}${slot} "${text}"`;
  }

  const ROLE_SELECTORS = {
    button: 'button, [role="button"], input[type="button"], input[type="submit"]',
    link: 'a[href], [role="link"]',
    textbox: 'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="file"]), textarea, [contenteditable="true"], [role="textbox"]',
    tab: '[role="tab"]',
    option: '[role="option"]',
    menuitem: '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]',
    checkbox: 'input[type="checkbox"], [role="checkbox"], [role="switch"]',
    combobox: '[role="combobox"], select',
    row: 'tr, [role="row"]',
    // Toasts are role=dialog too; they are notices, not dialogs a person works in.
    dialog: '[role="dialog"]:not([data-slot="toast"]), [role="alertdialog"]:not([data-slot="toast"])',
  };
  ROLE_SELECTORS.any = Object.values(ROLE_SELECTORS).join(", ") + ', [tabindex="0"]';

  const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();

  function accessibleName(el) {
    const label = el.getAttribute("aria-label");
    if (label) return clean(label);
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const text = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
      if (clean(text)) return clean(text);
    }
    if (el.id) {
      const forLabel = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (forLabel) return clean(forLabel.textContent);
    }
    const wrap = el.closest("label");
    if (wrap && wrap !== el) return clean(wrap.textContent);
    if (el.matches("input, textarea") && el.getAttribute("placeholder")) return clean(el.getAttribute("placeholder"));
    const text = clean(el.innerText ?? el.textContent);
    if (text) return text;
    return clean(el.getAttribute("title") ?? el.value ?? "");
  }

  function visible(el) {
    if (el.closest('[inert], [aria-hidden="true"]')) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0;
  }

  function candidates(spec) {
    const scope = spec.within ? [...document.querySelectorAll(spec.within)].filter(visible).at(-1) : document;
    if (!scope) return [];
    const match = spec.pattern ? (name) => new RegExp(spec.pattern, spec.flags).test(name) : (name) => name === spec.name;
    return [...scope.querySelectorAll(ROLE_SELECTORS[spec.role])].filter((el) => visible(el) && match(accessibleName(el)));
  }

  function locate(spec) {
    const el = candidates(spec)[spec.nth];
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rect = el.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  function valueOf(spec) {
    const el = candidates(spec)[spec.nth];
    return el ? (el.value ?? el.textContent ?? "") : null;
  }

  function interactive() {
    return [...document.querySelectorAll(ROLE_SELECTORS.any)].filter(visible).map((el) => {
      const rect = el.getBoundingClientRect();
      return { tag: el.tagName.toLowerCase(), role: el.getAttribute("role"), name: accessibleName(el).slice(0, 60), w: Math.round(rect.width), h: Math.round(rect.height) };
    });
  }

  /** Inline links inside running text are exempt, as WCAG target-size allows. */
  function isInlineTextLink(el) {
    if (el.tagName !== "A") return false;
    if (getComputedStyle(el).display !== "inline") return false;
    const parent = el.parentElement;
    return Boolean(parent && clean(parent.textContent).length > clean(el.textContent).length + 10);
  }

  /** A target passes when its centre and the four points 21.5 px out along each axis hit-test to it, so padding pseudo-elements count and rounded corners do not. */
  function hitsOwn(el, x, y) {
    const hit = document.elementFromPoint(x, y);
    return Boolean(hit && (hit === el || el.contains(hit)));
  }

  function tapTargets() {
    const out = { total: 0, failing: [] };
    const scroller = document.getElementById("main-content");
    const saved = [window.scrollY, scroller?.scrollTop ?? 0];
    for (const el of document.querySelectorAll(ROLE_SELECTORS.any)) {
      if (!visible(el) || el.matches(":disabled, [aria-disabled='true']") || isInlineTextLink(el)) continue;
      if (el.matches("tr, [role='row'], [role='dialog'], [role='alertdialog'], [role='application'], textarea")) continue;
      // A control inside a larger control is reached through the larger one.
      if (el.parentElement?.closest('button, a[href], [role="button"], label')) continue;
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const rect = el.getBoundingClientRect();
      // A control parked off screen, such as a skip link before focus, is not a tap target.
      if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) continue;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const points = [[0, 0], [-21.5, 0], [21.5, 0], [0, -21.5], [0, 21.5]];
      const ok = points.every(([dx, dy]) => hitsOwn(el, cx + dx, cy + dy));
      out.total++;
      if (!ok) out.failing.push({ name: accessibleName(el).slice(0, 50) || el.tagName.toLowerCase(), w: Math.round(rect.width), h: Math.round(rect.height) });
    }
    window.scrollTo(0, saved[0]);
    if (scroller) scroller.scrollTop = saved[1];
    return out;
  }

  function horizontalOverflow() {
    const root = document.scrollingElement ?? document.documentElement;
    const main = document.getElementById("main-content");
    const vw = window.innerWidth;
    const wide = [...document.querySelectorAll("body *")].filter((el) => {
      if (!visible(el)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.right <= vw + 1) return false;
      // Content inside its own horizontal scroller is a deliberate overflow.
      for (let p = el.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if ((ox === "auto" || ox === "scroll") && p !== root && p !== main && p !== document.body) return false;
      }
      return true;
    }).slice(0, 5).map(describe);
    return { page: root.scrollWidth - root.clientWidth, main: main ? main.scrollWidth - main.clientWidth : 0, wide };
  }

  function toRgb(value) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#000";
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b];
  }

  function luminance([r, g, b]) {
    const c = [r, g, b].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }

  function contrast(fg, bg) {
    const [a, b] = [luminance(toRgb(fg)), luminance(toRgb(bg))].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  }

  function tokenContrast(pairs) {
    const style = getComputedStyle(document.documentElement);
    return pairs.map(([fg, bg, min]) => {
      const ratio = contrast(style.getPropertyValue(`--${fg}`).trim(), style.getPropertyValue(`--${bg}`).trim());
      return { fg, bg, min, ratio: Math.round(ratio * 100) / 100, pass: ratio >= min };
    });
  }

  function clsSince(t0) {
    const after = shifts.filter((s) => s.t >= t0);
    return {
      all: after.reduce((sum, s) => sum + s.value, 0),
      unexpected: after.filter((s) => !s.hadRecentInput).reduce((sum, s) => sum + s.value, 0),
      sources: [...new Set(after.filter((s) => s.value > 0.001).map((s) => s.source).filter(Boolean))].slice(0, 5),
    };
  }

  window.__ux = { locate, valueOf, interactive, tapTargets, horizontalOverflow, tokenContrast, clsSince, now: () => performance.now() };
})();
