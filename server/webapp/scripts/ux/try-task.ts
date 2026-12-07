// Dev helper: `bun scripts/ux/try-task.ts <task id>` runs one task with step timings (UX_DEBUG=1).

import { resolve } from "node:path";

import { Browser } from "./cdp.ts";
import { DESKTOP, openPage } from "./session.ts";
import { ensureSeed, startStack } from "./stack.ts";
import { TASKS } from "./tasks.ts";

const seed = resolve(import.meta.dir, "../../../../data/ux/seed.db");
await ensureSeed(seed);
const stack = await startStack(seed, 8833);
const browser = await Browser.launch();
try {
  const page = await openPage(browser, stack.baseUrl, DESKTOP, "light");
  for (const task of TASKS.filter((t) => process.argv.slice(2).includes(t.id))) {
    await page.goto(`${stack.baseUrl}${task.start}`);
    page.resetCounts();
    const t0 = performance.now();
    await task.run(page, { today: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()), statementCsv: stack.statementCsv });
    console.log(task.id, Math.round(performance.now() - t0), "ms", page.clicks, "clicks", page.keys, "keys");
  }
} finally {
  await browser.close();
  await stack.stop();
}
