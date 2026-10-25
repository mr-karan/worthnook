// Dev helper: `bun scripts/ux/shifts.ts <path> [phone]` lists every layout shift on load with each moved node's rects.

import { resolve } from "node:path";

import { Browser } from "./cdp.ts";
import { DESKTOP, openPage, PHONE } from "./session.ts";
import { ensureSeed, startStack } from "./stack.ts";

const seed = resolve(import.meta.dir, "../../../../data/ux/seed.db");
await ensureSeed(seed);
const stack = await startStack(seed, 8834);
const browser = await Browser.launch();
try {
  const [path = "/app/overview", vp] = process.argv.slice(2);
  const page = await openPage(browser, stack.baseUrl, vp === "phone" ? PHONE : DESKTOP, "light");
  await page.addInitScript(`window.__allShifts = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__allShifts.push({ v: +e.value.toFixed(4), t: Math.round(e.startTime), input: e.hadRecentInput, src: e.sources.map((s) => { const el = s.node instanceof Element ? s.node : s.node?.parentElement; return { el: el ? el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ').slice(0, 4).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 30) + '"' : null, prev: [s.previousRect.y, s.previousRect.height].map(Math.round), cur: [s.currentRect.y, s.currentRect.height].map(Math.round) }; }) }); }).observe({ type: 'layout-shift', buffered: true });`);
  await page.goto(`${stack.baseUrl}${path}`);
  await Bun.sleep(800);
  console.log(JSON.stringify(await page.eval("window.__allShifts"), null, 1));
} finally {
  await browser.close();
  await stack.stop();
}
