// Dev helper: `bun scripts/ux/explore.ts <path> [click:Name ...]` prints the controls a page shows.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Browser } from "./cdp.ts";
import { DESKTOP, openPage, PHONE } from "./session.ts";
import { ensureSeed, startStack } from "./stack.ts";

const seed = resolve(import.meta.dir, "../../../../data/ux/seed.db");
await ensureSeed(seed);
const stack = await startStack(seed, 8831);
const browser = await Browser.launch();
try {
  const [path = "/app/overview", ...steps] = process.argv.slice(2);
  const page = await openPage(browser, stack.baseUrl, process.env.PHONE ? PHONE : DESKTOP, "light");
  await page.goto(`${stack.baseUrl}${path}`);
  for (const step of steps) {
    const [kind, ...rest] = step.split(":");
    const arg = rest.join(":");
    if (kind === "click") await page.click({ name: new RegExp(arg) });
    else if (kind === "type") await page.type(arg);
    else if (kind === "press") await page.press(arg as "Enter");
    else if (kind === "upload") await page.setFiles(arg, [stack.statementCsv]);
    else if (kind === "shot") await page.screenshot(arg);
    else if (kind === "eval") console.log(JSON.stringify(await page.eval(arg)));
    else if (kind === "axe") {
      await page.eval(`(0, eval)(${JSON.stringify(readFileSync(resolve(import.meta.dir, "../../node_modules/axe-core/axe.min.js"), "utf8"))})`);
      console.log(JSON.stringify(await page.eval(`axe.run(document, { resultTypes: ['violations'] }).then((r) => r.violations${arg ? `.filter((v) => v.id === ${JSON.stringify(arg)})` : ""}.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 200) + " :: " + n.failureSummary.slice(0, 160)) })))`), null, 1));
    }
    await page.settle();
  }
  console.log(await page.eval("location.pathname + location.search"));
  for (const el of await page.eval<{ tag: string; role: string | null; name: string; w: number; h: number }[]>("window.__ux.interactive()")) {
    console.log(`${el.tag}${el.role ? `[${el.role}]` : ""} "${el.name}" ${el.w}x${el.h}`);
  }
  if (process.env.TEXT) console.log(await page.eval("document.querySelector('#main-content, [role=dialog]')?.innerText ?? document.body.innerText"));
} finally {
  await browser.close();
  await stack.stop();
}
