// Frozen UX scorer for the web client. See scripts/ux-rubric.md for what it measures and how it weighs it.
//
//   bun scripts/ux-score.ts run --out <dir>                       objective checks, task timings, screenshots
//   bun scripts/ux-score.ts packet --before <run> [--after <run>] --out <dir> [--screens a,b]
//                                                                   blind A/B packet for the judge (A only without --after), key kept apart
//   bun scripts/ux-score.ts score --run <run> --design <design.json>   weighted total from a run and design scores
//   bun scripts/ux-score.ts design --packet <dir> --verdict <json> [--base <design.json>] --out <design.json>
//                                                                   turns a judge verdict into per-screen design scores
//   bun scripts/ux-score.ts noise --runs r1,r2,r3 --designs d1,d2,d3 --out <design.json>
//                                                                   run-to-run spread per part; writes the mean baseline design

import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { Browser, type Page, type Theme, type Viewport } from "./ux/cdp.ts";
import { ROUTE_STEPS, SCREENS, TOKEN_PAIRS } from "./ux/screens.ts";
import { DESKTOP, openPage, PHONE } from "./ux/session.ts";
import { ensureSeed, startStack } from "./ux/stack.ts";
import { TASKS } from "./ux/tasks.ts";

const SEED = resolve(import.meta.dir, "../../../data/ux/seed.db");
const AXE = readFileSync(resolve(import.meta.dir, "../node_modules/axe-core/axe.min.js"), "utf8");
const PORT = Number(process.env.UX_PORT ?? 8832);
/** Late layout shifts (a slow query, a font) land after the network settles. */
const SHIFT_GRACE_MS = 600;
const VARIANTS: { viewport: Viewport; theme: Theme }[] = [
  { viewport: DESKTOP, theme: "light" },
  { viewport: DESKTOP, theme: "dark" },
  { viewport: PHONE, theme: "light" },
  { viewport: PHONE, theme: "dark" },
];
/** The judge sees each screen at these two variants. */
const JUDGED = ["desktop-light", "phone-dark"] as const;
const RUBRIC_ITEMS = ["purpose", "hierarchy", "consistency", "calm", "polish"] as const;

interface Shift { scenario: string; variant: string; cls: number; sources: string[] }
interface AxeIssue { id: string; impact: string; nodes: number; target: string }
interface ScreenCheck { screen: string; variant: string; axe: AxeIssue[]; overflow?: { page: number; main: number; wide: string[] }; taps?: { total: number; failing: { name: string; w: number; h: number }[] } }
interface TaskResult { id: string; completed: boolean; clicks: number; keys: number; ms: number; error?: string }
interface RunResult {
  at: string;
  shifts: Shift[];
  checks: ScreenCheck[];
  tokens: { theme: Theme; pairs: { fg: string; bg: string; min: number; ratio: number; pass: boolean }[] }[];
  tasks: TaskResult[];
  shots: Record<string, string>;
}

const variantName = (v: { viewport: Viewport; theme: Theme }) => `${v.viewport.name}-${v.theme}`;

async function cls(page: Page, since: number, kind: "unexpected" | "all"): Promise<{ cls: number; sources: string[] }> {
  await Bun.sleep(SHIFT_GRACE_MS);
  const r = await page.eval<{ all: number; unexpected: number; sources: string[] }>(`window.__ux.clsSince(${since})`);
  return { cls: Math.round(r[kind] * 10_000) / 10_000, sources: r.sources };
}

async function axe(page: Page): Promise<AxeIssue[]> {
  await page.eval(`typeof axe === "undefined" ? (0, eval)(${JSON.stringify(AXE)}) : null`);
  const violations = await page.eval<{ id: string; impact: string; nodes: { target: string[] }[] }[]>(
    "axe.run(document, { resultTypes: ['violations'] }).then((r) => r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.map((n) => ({ target: n.target })) })))",
  );
  return violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, target: v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ") }));
}

async function runChecks(browser: Browser, baseUrl: string, shotsDir: string, result: RunResult) {
  for (const variant of VARIANTS) {
    const name = variantName(variant);
    const page = await openPage(browser, baseUrl, variant.viewport, variant.theme);
    result.tokens.push(...(variant.viewport === DESKTOP ? [{ theme: variant.theme, pairs: await page.eval<RunResult["tokens"][number]["pairs"]>(`window.__ux.tokenContrast(${JSON.stringify(TOKEN_PAIRS)})`) }] : []));

    for (const screen of SCREENS) {
      await page.goto(`${baseUrl}${screen.path}`);
      if (!screen.open) result.shifts.push({ scenario: `load:${screen.id}`, variant: name, ...(await cls(page, 0, "unexpected")) });
      else {
        const t = await page.eval<number>("window.__ux.now()");
        await screen.open(page);
        await page.settle();
        result.shifts.push({ scenario: `open:${screen.id}`, variant: name, ...(await cls(page, t, "all")) });
      }
      // The screenshot comes before the checks, because the tap check scrolls elements, dialogs' own scrollers included.
      const shot = join(shotsDir, `${screen.id}-${name}.png`);
      await page.eval("(() => { window.scrollTo(0, 0); const m = document.getElementById('main-content'); if (m) m.scrollTop = 0; })()");
      await page.settle(100);
      await page.screenshot(shot);
      result.shots[`${screen.id}-${name}`] = createHash("sha256").update(readFileSync(shot)).digest("hex").slice(0, 16);
      const check: ScreenCheck = { screen: screen.id, variant: name, axe: await axe(page) };
      if (variant.viewport === PHONE) {
        check.overflow = await page.eval("window.__ux.horizontalOverflow()");
        check.taps = await page.eval("window.__ux.tapTargets()");
      }
      result.checks.push(check);
    }

    for (const step of ROUTE_STEPS) {
      await page.goto(`${baseUrl}${step.from}`);
      const t = await page.eval<number>("window.__ux.now()");
      try {
        await page.click({ role: "link", name: step.link }, 3000);
      } catch {
        continue;
      }
      await page.settle();
      result.shifts.push({ scenario: `route:${step.from}->${step.link.source}`, variant: name, ...(await cls(page, t, "all")) });
    }

    await page.goto(`${baseUrl}/app/transactions`);
    await page.click({ role: "textbox", name: "Search transactions" });
    let t = await page.eval<number>("window.__ux.now()");
    await page.type("Swiggy");
    await page.settle();
    result.shifts.push({ scenario: "filter:activity-search", variant: name, ...(await cls(page, t, "all")) });

    await page.goto(`${baseUrl}/app/budget`);
    t = await page.eval<number>("window.__ux.now()");
    await page.click({ role: "button", name: /^\d+ overspent$/ });
    await page.settle();
    result.shifts.push({ scenario: "filter:plan-overspent", variant: name, ...(await cls(page, t, "all")) });

    await page.send("Target.closeTarget", { targetId: page.targetId }).catch(() => undefined);
  }
}

async function runTasks(browser: Browser, baseUrl: string, statementCsv: string, failDir: string, result: RunResult) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const page = await openPage(browser, baseUrl, DESKTOP, "light");
  for (const task of TASKS) {
    await page.goto(`${baseUrl}${task.start}`);
    page.resetCounts();
    const t0 = performance.now();
    try {
      await task.run(page, { today, statementCsv });
      await page.settle(200);
      result.tasks.push({ id: task.id, completed: true, clicks: page.clicks, keys: page.keys, ms: Math.round(performance.now() - t0) });
    } catch (err) {
      await page.screenshot(join(failDir, `task-${task.id}.png`)).catch(() => undefined);
      result.tasks.push({ id: task.id, completed: false, clicks: page.clicks, keys: page.keys, ms: Math.round(performance.now() - t0), error: String(err) });
    }
  }
}

async function run(out: string) {
  const shotsDir = join(out, "shots");
  mkdirSync(shotsDir, { recursive: true });
  await ensureSeed(SEED);
  const stack = await startStack(SEED, PORT);
  const browser = await Browser.launch();
  const stop = () => void Promise.allSettled([browser.close(), stack.stop()]).then(() => process.exit(130));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const result: RunResult = { at: new Date().toISOString(), shifts: [], checks: [], tokens: [], tasks: [], shots: {} };
  try {
    await runChecks(browser, stack.baseUrl, shotsDir, result);
    await runTasks(browser, stack.baseUrl, stack.statementCsv, out, result);
  } finally {
    await browser.close();
    await stack.stop();
  }
  writeFileSync(join(out, "run.json"), JSON.stringify(result, null, 2));
  const objective = scoreObjective(result);
  writeFileSync(join(out, "objective.json"), JSON.stringify(objective, null, 2));
  console.log(JSON.stringify(objective.parts));
  console.log(`objective ${objective.total.toFixed(2)} / 50`);
}

// Scoring. Each part maps to [0, 1] and then to its weight; the weights sum to 50 for the objective half.

const IMPACT = { critical: 4, serious: 3, moderate: 2, minor: 1 } as Record<string, number>;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function scoreObjective(r: RunResult) {
  const stability = mean(r.shifts.map((s) => Math.max(0, 1 - s.cls / 0.1)));
  const a11y = mean(r.checks.map((c) => 1 / (1 + c.axe.reduce((sum, v) => sum + v.nodes * (IMPACT[v.impact] ?? 1), 0) / 10)));
  const pairs = r.tokens.flatMap((t) => t.pairs);
  const contrast = pairs.length ? pairs.filter((p) => p.pass).length / pairs.length : 0;
  const phone = r.checks.filter((c) => c.overflow);
  const overflow = phone.length ? phone.filter((c) => c.overflow!.page <= 0 && c.overflow!.main <= 0 && c.overflow!.wide.length === 0).length / phone.length : 0;
  const taps = mean(phone.map((c) => (c.taps!.total ? 1 - c.taps!.failing.length / c.taps!.total : 1)));
  const tasks = mean(r.tasks.map((t) => (t.completed ? 0.5 * Math.min(1, 2 / (t.clicks + t.keys)) + 0.5 * Math.min(1, 1000 / t.ms) : 0)));
  const parts = {
    stability: stability * 10,
    accessibility: a11y * 10,
    contrast: contrast * 5,
    overflow: overflow * 5,
    taps: taps * 10,
    tasks: tasks * 10,
  };
  return { parts, total: Object.values(parts).reduce((a, b) => a + b, 0) };
}

/** Design: each screen's rubric mean (1 to 5) mapped to 0..50 over all screens. */
function scoreDesign(design: Record<string, number>) {
  return ((mean(SCREENS.map((s) => design[s.id] ?? 1)) - 1) / 4) * 50;
}

function score(runDir: string, designPath: string) {
  const r = JSON.parse(readFileSync(join(runDir, "run.json"), "utf8")) as RunResult;
  const design = JSON.parse(readFileSync(designPath, "utf8")) as Record<string, number>;
  const objective = scoreObjective(r);
  const d = scoreDesign(design);
  const summary = { objective: objective.parts, objectiveTotal: objective.total, design: d, total: objective.total + d };
  console.log(JSON.stringify(summary, null, 2));
}

/** Builds a blind packet: per screen, versions A and B in a random order; the key goes beside the packet, never in it. */
function packet(beforeDir: string, afterDir: string | null, out: string, only: string[] | null) {
  mkdirSync(out, { recursive: true });
  const key: Record<string, { A: "before" | "after"; B?: "before" | "after" }> = {};
  const lines: string[] = [];
  for (const screen of SCREENS) {
    if (only && !only.includes(screen.id)) continue;
    const flip = afterDir !== null && Math.random() < 0.5;
    key[screen.id] = afterDir === null ? { A: "before" } : flip ? { A: "after", B: "before" } : { A: "before", B: "after" };
    lines.push(`## ${screen.id}`);
    for (const side of afterDir === null ? (["A"] as const) : (["A", "B"] as const)) {
      const src = key[screen.id]![side] === "before" ? beforeDir : afterDir!;
      for (const variant of JUDGED) {
        const file = `${screen.id}-${side}-${variant}.png`;
        copyFileSync(join(src, "shots", `${screen.id}-${variant}.png`), join(out, file));
        lines.push(`- ${side} ${variant}: ${join(out, file)}`);
      }
    }
  }
  writeFileSync(join(out, "packet.md"), lines.join("\n") + "\n");
  writeFileSync(`${out}.key.json`, JSON.stringify(key, null, 2));
  console.log(join(out, "packet.md"));
}

type Verdict = Record<string, { A: Record<(typeof RUBRIC_ITEMS)[number], number>; B: Record<(typeof RUBRIC_ITEMS)[number], number> }>;

/** Unblinds a verdict. A single-version packet gives absolute scores; a pair moves each base score by its paired after-minus-before delta. */
function design(packetDir: string, verdictPath: string, basePath: string | null, out: string) {
  const key = JSON.parse(readFileSync(`${packetDir}.key.json`, "utf8")) as Record<string, { A: string; B?: string }>;
  const verdict = JSON.parse(readFileSync(verdictPath, "utf8")) as Verdict;
  const base = basePath ? (JSON.parse(readFileSync(basePath, "utf8")) as Record<string, number>) : {};
  const next: Record<string, number> = { ...base };
  const deltas: Record<string, number> = {};
  for (const [screen, sides] of Object.entries(key)) {
    const v = verdict[screen];
    if (!v) throw new Error(`verdict has no scores for ${screen}`);
    const avg = (side: "A" | "B") => mean(RUBRIC_ITEMS.map((item) => {
      const n = v[side]?.[item];
      if (typeof n !== "number" || n < 1 || n > 5) throw new Error(`bad ${screen} ${side} ${item}: ${n}`);
      return n;
    }));
    if (!sides.B) {
      next[screen] = avg("A");
      continue;
    }
    const after = sides.A === "after" ? avg("A") : avg("B");
    const before = sides.A === "before" ? avg("A") : avg("B");
    deltas[screen] = Math.round((after - before) * 100) / 100;
    next[screen] = (base[screen] ?? before) + (after - before);
  }
  writeFileSync(out, JSON.stringify(next, null, 2));
  console.log(JSON.stringify({ deltas, designScore: scoreDesign(next) }, null, 2));
}

const sd = (xs: number[]) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)) * (xs.length / Math.max(1, xs.length - 1)));

/** Noise from repeated baseline runs: the objective spread per part, and each screen's judge spread converted to points. */
function noise(runDirs: string[], designPaths: string[], out: string) {
  const objectives = runDirs.map((d) => scoreObjective(JSON.parse(readFileSync(join(d, "run.json"), "utf8")) as RunResult));
  const parts = Object.keys(objectives[0]!.parts) as (keyof (typeof objectives)[number]["parts"])[];
  const spread = Object.fromEntries(parts.map((p) => {
    const xs = objectives.map((o) => o.parts[p]);
    return [p, { mean: mean(xs), spread: Math.max(...xs) - Math.min(...xs) }];
  }));
  const designs = designPaths.map((p) => JSON.parse(readFileSync(p, "utf8")) as Record<string, number>);
  const perScreen = Object.fromEntries(SCREENS.map((s) => {
    const xs = designs.map((d) => d[s.id] ?? 1);
    return [s.id, { mean: mean(xs), sd: sd(xs) }];
  }));
  const meanDesign = Object.fromEntries(Object.entries(perScreen).map(([k, v]) => [k, v.mean]));
  writeFileSync(out, JSON.stringify(meanDesign, null, 2));
  const pointsPerScreenUnit = 50 / 4 / SCREENS.length;
  const objectiveTotals = objectives.map((o) => o.total);
  const designTotals = designs.map(scoreDesign);
  console.log(JSON.stringify({
    objective: spread,
    objectiveTotal: { mean: mean(objectiveTotals), spread: Math.max(...objectiveTotals) - Math.min(...objectiveTotals) },
    designPerScreen: perScreen,
    designScreenNoisePoints: Object.fromEntries(Object.entries(perScreen).map(([k, v]) => [k, Math.round(2 * v.sd * pointsPerScreenUnit * 1000) / 1000])),
    designTotal: { mean: mean(designTotals), spread: Math.max(...designTotals) - Math.min(...designTotals) },
    baselineTotal: mean(objectiveTotals) + scoreDesign(meanDesign),
  }, null, 2));
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, before: { type: "string" }, after: { type: "string" }, screens: { type: "string" }, run: { type: "string" }, design: { type: "string" }, packet: { type: "string" }, verdict: { type: "string" }, base: { type: "string" }, runs: { type: "string" }, designs: { type: "string" } },
});
const need = (v: string | undefined, flag: string) => {
  if (!v) throw new Error(`missing --${flag}`);
  return v;
};
switch (positionals[0]) {
  case "run": await run(need(values.out, "out")); break;
  case "packet": packet(need(values.before, "before"), values.after ?? null, need(values.out, "out"), values.screens ? values.screens.split(",") : null); break;
  case "score": score(need(values.run, "run"), need(values.design, "design")); break;
  case "design": design(need(values.packet, "packet"), need(values.verdict, "verdict"), values.base ?? null, need(values.out, "out")); break;
  case "noise": noise(need(values.runs, "runs").split(","), need(values.designs, "designs").split(","), need(values.out, "out")); break;
  default: console.error("usage: bun scripts/ux-score.ts run|packet|score|design|noise ..."); process.exit(2);
}
