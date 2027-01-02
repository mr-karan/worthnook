import { setSystemTime } from "bun:test";
import { $ } from "bun";
import { eq, sql } from "../../server/node_modules/drizzle-orm/index.js";
import { logPurchase, tripAgent } from "./agent.ts";
import { DEV_USERNAME, DEV_PASSWORD } from "../../server/scripts/dev-login.ts";
import { createApp } from "../../server/src/app.ts";
import { addApp } from "../../server/src/auth/apps.ts";
import { loadConfig } from "../../server/src/config.ts";
import { getDb } from "../../server/src/db/index.ts";
import { users } from "../../server/src/db/schema.ts";

// [film] is set for the launch film: what the agent does before the recording, and the parts of the clip in order.
// The seed script this process imports reads --dev-passwords.
const [name, route, theme, tmp, part, viewport, film] = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
if (!tmp || !name || !route || !theme || !viewport) throw new Error("Use just capture-site or just film-launch");
const launch: { before: string[]; parts: string[] } | null = film ? JSON.parse(film) : null;

// Freeze only this new process. The public demo still follows the household clock.
setSystemTime(new Date("2026-12-16T06:00:00Z"));
await import("../../server/scripts/seed-demo.ts");
const config = loadConfig();
const db = getDb(config.dbPath);
// The seed can add both people in the same millisecond. Keep the owner first in Settings.
db.update(users).set({ createdAt: sql`${users.createdAt} + 1` }).where(eq(users.role, "member")).run();
const app = createApp({ config, db });
const path = name === "apps" ? "/" + route : "/app/" + route;
const token = name === "apps" ? addApp(db, { name: "Left to spend", access: { plan: "read" } }).token : "";
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0, idleTimeout: 255,
  fetch: (request, server) => new URL(request.url).pathname === path && name === "apps"
    ? new Response(Bun.file(`${import.meta.dir}/../../examples/${route}/index.html`)) : app.fetch(request, { server }),
});
const mcp = new URL("/api/v1/mcp", server.url);

// Cookies ignore ports. Use a different host from the developer's own ledger.
const tab = "worthnook-" + crypto.randomUUID().slice(0, 10);
const origin = `http://${tab}.localhost:${server.port}`;
const { width, height, deviceScaleFactor, mobile } = JSON.parse(viewport);
const execute = (code: string) => $`browse execute --tab ${tab} ${code}`.quiet();
const credentials = JSON.stringify({ username: DEV_USERNAME, password: DEV_PASSWORD });
let agent: Awaited<ReturnType<typeof tripAgent>> | undefined;
try {
  await $`browse tabs --action new --id ${tab} --url ${origin}/api/v1/health --keepVisible`.quiet();
  // Browse captures at the scale of the screen Chrome is on, whatever the viewport asks for.
  const scale = await $`browse eval ${"devicePixelRatio"} --tab ${tab}`.json();
  if (scale < deviceScaleFactor) throw new Error(`Move Chrome to a screen at ${deviceScaleFactor * 100}% scale. This one is at ${scale * 100}%.`);
  await $`browse emulate --tab ${tab} --viewport ${viewport} --colorScheme ${theme}`.quiet();
  await execute(`
    await page.evaluate(async () => {
      const r = await fetch('/api/v1/auth/login', { method: 'POST', headers: {'content-type':'application/json'},
        body: JSON.stringify(${credentials}) });
      if (!r.ok) throw new Error('Demo login failed');
      localStorage.setItem('worthnook_theme', '${theme}');
    });
    await page.goto('${origin}${path}');
    await page.waitForSelector('main h1');
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await page.waitForTimeout(500);
  `).catch(() => { throw new Error("Could not open the demo"); });

  const story = await Bun.file(import.meta.dir + "/page.js").text() + await Bun.file(import.meta.dir + (launch ? "/launch.js" : "/stories.js")).text();
  const run = (step = part) => execute(`const name = "${name}", tmp = "${tmp}", token = "${token}", part = "${step}", mobile = ${mobile};\n${story}`);
  // A part named after something the agent does is its request over MCP. Any other part is the page's.
  const act = async (step: string) => {
    if (!["log", "tag", "total", "report"].includes(step)) return run(step);
    agent ??= await tripAgent(db, mcp, tmp + "/agent.json");
    await agent[step as "log"]();
  };
  await run("prepare");
  for (const step of launch?.before ?? []) await act(step);
  if (part === "still") {
    if (name === "agent" && !launch) await logPurchase(db, mcp);
    await run();
  } else {
    await $`browse recording ${tab} start --path ${tmp}/clip.mkv --quality 97 --frameRate 30`.quiet();
    if (launch) {
      for (const step of launch.parts) await act(step);
    } else {
      if (name === "agent") {
        await Bun.sleep(1350);
        await logPurchase(db, mcp);
      }
      await run();
    }
    const result = await $`browse recording ${tab} stop`.json();
    if (result.width !== width * deviceScaleFactor || result.height !== height * deviceScaleFactor) {
      throw new Error(`Expected a 2x recording, got ${result.width}x${result.height}`);
    }
    await Bun.write(tmp + "/duration", String(result.durationMs / 1000));
  }
} finally {
  await agent?.close();
  await $`browse tabs --action close --tab ${tab}`.quiet().nothrow();
  server.stop(true);
}
