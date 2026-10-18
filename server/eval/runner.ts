import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

import { z } from "zod";

import { loadConfig, type AppConfig } from "../src/config.ts";
import { LlmOutputError } from "../src/llm/client.ts";
import { predict } from "./predict.ts";
import { CONFIDENT, chooseThresholds, corpusRow, recordedCase, recordedRun, score, type CorpusRow, type Prediction, type RecordedCase, type RecordedRun, type Task, type TaskScores, type Usage } from "./scoring.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const serverRoot = resolve(here, "..");
/** In report order: the inputs the household uses most come first. */
const TASKS = { quick: "quickEntry", statements: "statementRow", categorise: "categorise", sms: "sms" } as const satisfies Record<string, Task>;

interface Options { tasks: Task[]; replay?: string; report?: string; cache: boolean }
function options(args: string[]): Options {
  const result: Options = { tasks: Object.values(TASKS), cache: true };
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--no-cache") { result.cache = false; continue; }
    if (flag !== "--task" && flag !== "--replay" && flag !== "--report") throw new Error(`Unknown option: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    if (flag === "--task") {
      if (value === "all") continue;
      if (!(value in TASKS)) throw new Error(`Unknown task: ${value}`);
      result.tasks = [TASKS[value as keyof typeof TASKS]];
    } else if (flag === "--replay") result.replay = value;
    else {
      if (!/^[a-z0-9-]+$/.test(value)) throw new Error("--report takes a lowercase name such as baseline");
      result.report = value;
    }
  }
  return result;
}

async function loadCorpus(): Promise<CorpusRow[]> {
  const files = [join(here, "corpus.jsonl")];
  const privateDir = join(here, "private");
  try {
    files.push(...(await readdir(privateDir)).filter((name) => name.endsWith(".jsonl")).sort().map((name) => join(privateDir, name)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const rows: CorpusRow[] = [], ids = new Set<string>();
  for (const file of files) {
    const lines = (await readFile(file, "utf8")).split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      try {
        const row = corpusRow.parse(JSON.parse(line));
        if (ids.has(row.id)) throw new Error(`Duplicate id: ${row.id}`);
        ids.add(row.id);
        rows.push(row);
      } catch (error) { throw new Error(`${file}:${index + 1}: ${String(error)}`); }
    }
  }
  return rows;
}

/// Source files whose text can change a model answer; a change invalidates the cache.
async function codeHash(): Promise<string> {
  const files: string[] = [join(here, "predict.ts"), join(here, "ledger.ts"), join(serverRoot, "src/config.ts"), join(serverRoot, "src/time.ts")];
  for (const dir of ["src/ai", "src/llm", "src/sms", "src/transactions"]) {
    for (const name of (await readdir(join(serverRoot, dir))).sort()) {
      if (name.endsWith(".ts") && !name.endsWith(".test.ts")) files.push(join(serverRoot, dir, name));
    }
  }
  const hash = createHash("sha256");
  for (const file of files) hash.update(relative(serverRoot, file)).update("\0").update(await readFile(file)).update("\0");
  return hash.digest("hex").slice(0, 16);
}

/// Token usage per case: chatJson returns only the answer, so the runner reads usage off the in-flight case's provider responses.
const usageScope = new AsyncLocalStorage<Usage>();
function meterModelCalls(modelBaseUrl: string): void {
  const original = globalThis.fetch;
  const prefix = modelBaseUrl.replace(/\/$/, "");
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const response = await original(input, init);
    const usage = usageScope.getStore();
    const url = input instanceof Request ? input.url : String(input);
    if (usage && url.endsWith("/decisions")) {
      usage.decisionCalls++;
      const body = z.object({ usage: z.object({ input_tokens: z.number().int().optional(), output_tokens: z.number().int().optional(), cost: z.number().optional() }).optional() })
        .safeParse(await response.clone().json().catch(() => null));
      usage.promptTokens += body.success ? body.data.usage?.input_tokens ?? 0 : 0;
      usage.completionTokens += body.success ? body.data.usage?.output_tokens ?? 0 : 0;
      if (body.success && body.data.usage?.cost !== undefined) usage.costUsd = (usage.costUsd ?? 0) + body.data.usage.cost;
    } else if (usage && url.startsWith(prefix)) {
      usage.calls++;
      const body = z.object({ usage: z.object({ prompt_tokens: z.number().int().optional(), completion_tokens: z.number().int().optional() }).optional() })
        .safeParse(await response.clone().json().catch(() => null));
      usage.promptTokens += body.success ? body.data.usage?.prompt_tokens ?? 0 : 0;
      usage.completionTokens += body.success ? body.data.usage?.completion_tokens ?? 0 : 0;
    }
    return response;
  }, original);
}

async function evaluate(row: CorpusRow, config: AppConfig): Promise<RecordedCase> {
  const usage: Usage = { calls: 0, decisionCalls: 0, promptTokens: 0, completionTokens: 0, costUsd: null };
  const start = performance.now();
  let result: { prediction: Prediction; error?: string };
  try {
    result = await usageScope.run(usage, () => predict(row, config));
  } catch (cause) {
    // A slow model is a miss the household would see, not an outage; the deadline can fire mid-body, past chatJson's rewording.
    const timedOut = cause instanceof Error && (cause.name === "TimeoutError" || cause.message.startsWith("LLM request timed out"));
    if (timedOut) result = { prediction: { status: "timeout" }, error: cause.message };
    else if (cause instanceof LlmOutputError || cause instanceof z.ZodError) result = { prediction: { status: "decode_failure" }, error: cause.message };
    // An outage is not a model miss. Stop rather than score it as one.
    else throw new Error(`Evaluation stopped at ${row.id}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
  return recordedCase.parse({
    id: row.id, task: row.task, provenance: row.provenance, expected: row.expected, prediction: result.prediction,
    latencyMs: Math.round(performance.now() - start), usage, ...(result.error ? { error: result.error } : {}),
  });
}

/// `decisions:<model>` categorises through a decision model and records raw probability and margin before any review threshold; other entries are chat models with decisions off.
const DECISIONS_PREFIX = "decisions:";
const DECISION_TASKS: readonly Task[] = ["categorise", "statementRow"];
function modelConfig(model: string, base: AppConfig): AppConfig {
  if (!model.startsWith(DECISIONS_PREFIX)) return { ...base, modelId: model, decisions: undefined };
  const baseUrl = process.env.WORTHNOOK_DECISIONS_BASE_URL ?? "https://openrouter.ai/api/alpha";
  // OpenRouter's decision route takes the same key as its chat route.
  const apiKey = process.env.WORTHNOOK_DECISIONS_API_KEY ?? (baseUrl.includes("openrouter.ai") ? base.modelApiKey : undefined);
  if (!apiKey) throw new Error(`${model} needs WORTHNOOK_DECISIONS_API_KEY`);
  return { ...base, decisions: { apiKey, baseUrl, model: model.slice(DECISIONS_PREFIX.length) } };
}

async function runModel(model: string, rows: CorpusRow[], base: AppConfig, hash: string, cache: boolean): Promise<RecordedRun> {
  const config = modelConfig(model, base);
  const cacheDir = join(here, "results", "cache");
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const concurrency = Math.max(1, Number(process.env.EVAL_CONCURRENCY ?? 1));
  const cases: RecordedCase[] = new Array(rows.length);
  let next = 0, cached = 0;
  async function worker(): Promise<void> {
    while (next < rows.length) {
      const index = next++;
      const row = rows[index]!;
      const key = createHash("sha256").update(JSON.stringify([row, model, config.modelId, config.modelBaseUrl, config.modelParserReasoningEffort, hash])).digest("hex");
      const file = join(cacheDir, `${key}.json`);
      if (cache) {
        const hit = await readFile(file, "utf8").then((text) => recordedCase.parse(JSON.parse(text))).catch(() => null);
        if (hit) { cases[index] = hit; cached++; continue; }
      }
      cases[index] = await evaluate(row, config);
      await writeFile(file, JSON.stringify(cases[index]), { mode: 0o600 });
      process.stderr.write(".");
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  process.stderr.write(`\n${model}: ${rows.length - cached} live, ${cached} cached\n`);
  return { version: 2, model, codeHash: hash, createdAt: new Date().toISOString(), cases };
}

const percent = (value: number | null): string => value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
const count = (value: { correct: number; total: number; accuracy: number | null }): string => `${percent(value.accuracy)} (${value.correct}/${value.total})`;
const TASK_TITLES: Record<Task, string> = { quickEntry: "Quick Entry", statementRow: "Statement row categorisation", categorise: "Payee categorisation", sms: "SMS parsing" };

/** USD per token, from OpenRouter's public model list. Decisions charges input only. */
type Pricing = Map<string, { input: number; output: number }>;
async function loadPricing(): Promise<Pricing> {
  const pricing: Pricing = new Map();
  const list = z.object({ data: z.array(z.object({ id: z.string(), pricing: z.object({ prompt: z.coerce.number(), completion: z.coerce.number() }) })) });
  const body = list.safeParse(await fetch("https://openrouter.ai/api/v1/models").then((r) => r.json()).catch(() => null));
  for (const model of body.success ? body.data.data : []) pricing.set(model.id, { input: model.pricing.prompt, output: model.pricing.completion });
  const decisions = list.safeParse(await fetch("https://openrouter.ai/api/v1/models?output_modalities=decisions").then((r) => r.json()).catch(() => null));
  for (const model of decisions.success ? decisions.data.data : []) pricing.set(`${DECISIONS_PREFIX}${model.id}`, { input: model.pricing.prompt, output: model.pricing.completion });
  return pricing;
}

function markdown(runs: { run: RecordedRun; scores: Partial<Record<Task, TaskScores>> }[], pricing: Pricing): string {
  const lines: string[] = [];
  for (const task of Object.values(TASKS)) {
    const scored = runs.filter(({ scores }) => scores[task]);
    if (!scored.length) continue;
    const first = scored[0]!.scores[task]!;
    lines.push(`## ${TASK_TITLES[task]} (${first.cases} cases)`, "", `| Metric | ${scored.map(({ run }) => `\`${run.model}\``).join(" | ")} |`, `| --- |${scored.map(() => " ---: |").join("")}`);
    const row = (name: string, cell: (scores: TaskScores, model: string) => string) => lines.push(`| ${name} | ${scored.map(({ run, scores }) => cell(scores[task]!, run.model)).join(" | ")} |`);
    for (const field of Object.keys(first.fields)) row(field, (scores) => count(scores.fields[field as keyof TaskScores["fields"]]!));
    row("all fields right", (scores) => count(scores.exact));
    row(`wrong at confidence >= ${CONFIDENT}`, (scores) => `${percent(scores.wrongConfident.rate)} (${scores.wrongConfident.count}/${scores.cases}; ${scores.wrongConfident.confident} confident)`);
    if (first.notATransaction) {
      row("not-a-transaction precision", (scores) => percent(scores.notATransaction!.precision));
      row("not-a-transaction recall", (scores) => percent(scores.notATransaction!.recall));
    }
    if (first.foreignCurrency) row("foreign amount refused", (scores) => count(scores.foreignCurrency!));
    row("decode failures / timeouts", (scores) => `${scores.decodeFailure.count} / ${scores.timeouts}`);
    row("latency p50 / p95", (scores) => `${scores.latencyMs.p50 ?? "n/a"} / ${scores.latencyMs.p95 ?? "n/a"} ms`);
    if (scored.some(({ scores }) => scores[task]!.decisionCalls)) row("Decisions calls / chat calls", (scores) => `${scores.decisionCalls} / ${scores.chatCalls}`);
    row("cost per 1,000 cases", (scores, model) => {
      // The provider's billed cost when it reports one, else tokens at list price.
      if (scores.costPerCase !== null) return `$${(scores.costPerCase * 1000).toFixed(3)}`;
      const price = pricing.get(model) ?? pricing.get(model.replace(/-\d{8}$/, ""));
      return price ? `$${(((scores.tokensPerCase.prompt ?? 0) * price.input + (scores.tokensPerCase.completion ?? 0) * price.output) * 1000).toFixed(3)}` : "n/a";
    });
    row("tokens per case (in / out)", (scores) => `${scores.tokensPerCase.prompt ?? "n/a"} / ${scores.tokensPerCase.completion ?? "n/a"}`);
    for (const bucket of first.calibration.keys()) {
      row(`calibration ${first.calibration[bucket]!.bucket}`, (scores) => count(scores.calibration[bucket]!));
    }
    lines.push("");
    for (const { run, scores } of scored) {
      const misses = scores[task]!.misses;
      lines.push(`<details><summary>${run.model}: ${misses.length} cases with a miss</summary>`, "");
      for (const miss of misses) lines.push(`- \`${miss.id}\`: ${miss.fields.join(", ")}`);
      lines.push("", "</details>", "");
    }
  }
  const thresholdRuns = runs.filter(({ run }) => run.cases.some((row) => row.task === "categorise" || row.task === "statementRow"));
  if (thresholdRuns.length) {
    lines.push("## Review thresholds (payee and statement-row categorisation)", "",
      "A suggestion is shown only when its probability (decision models) or self-reported confidence (chat models) reaches the minimum and, for decision models, it leads the runner-up by the margin. Each cell: the most accurate thresholds whose wrong suggestions stay within the budget. Accuracy counts a blank as right where no category was expected.", "",
      "| Model | Budget | Min p | Min margin | Accuracy | Wrong shown | Coverage |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const { run } of thresholdRuns) {
      for (const budget of [0.02, 0.05]) {
        const choice = chooseThresholds(run.cases, budget);
        lines.push(choice
          ? `| \`${run.model}\` | ${percent(budget)} | ${choice.minProbability.toFixed(2)} | ${choice.minMargin.toFixed(2)} | ${percent(choice.accuracy)} | ${percent(choice.wrongShown)} | ${percent(choice.coverage)} |`
          : `| \`${run.model}\` | ${percent(budget)} | n/a | n/a | n/a | n/a | n/a |`);
      }
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  // One ai_call line per case would bury the report.
  process.env.WORTHNOOK_LOG_LEVEL ??= "warn";
  const opts = options(process.argv.slice(2));
  let runs: RecordedRun[];
  if (opts.replay) {
    // Several files merge by model, a later case replacing an earlier one with the same id, so a re-run of one task joins the matrix.
    const merged = new Map<string, RecordedRun>();
    for (const file of opts.replay.split(",")) {
      const run = recordedRun.parse(JSON.parse(await readFile(resolve(file), "utf8")));
      const previous = merged.get(run.model);
      const cases = new Map([...(previous?.cases ?? []), ...run.cases].map((row) => [row.id, row]));
      merged.set(run.model, { ...run, codeHash: previous && previous.codeHash !== run.codeHash ? `${previous.codeHash}+${run.codeHash}` : run.codeHash, cases: [...cases.values()] });
    }
    runs = [...merged.values()];
  } else {
    const config = loadConfig();
    if (!config.modelApiKey) throw new Error("AI not configured: set WORTHNOOK_MODEL_API_KEY (use a local placeholder key for Ollama)");
    const models = (process.env.EVAL_MODELS ?? config.modelId).split(",").map((model) => model.trim()).filter(Boolean);
    const rows = (await loadCorpus()).filter((row) => opts.tasks.includes(row.task));
    if (!rows.length) throw new Error("No corpus rows for the selected task");
    meterModelCalls(config.modelBaseUrl);
    const hash = await codeHash();
    runs = [];
    for (const model of models) {
      const selected = model.startsWith(DECISIONS_PREFIX) ? rows.filter((row) => DECISION_TASKS.includes(row.task)) : rows;
      runs.push(await runModel(model, selected, config, hash, opts.cache));
    }
  }
  const resultDir = join(here, "results");
  await mkdir(resultDir, { recursive: true, mode: 0o700 });
  const scored = runs.map((run) => {
    const cases = run.cases.filter((row) => opts.tasks.includes(row.task));
    return { run: { ...run, cases }, scores: score(cases) };
  });
  const pricing = await loadPricing();
  console.log(markdown(scored, pricing));
  for (const { run, scores } of scored) {
    const file = join(resultDir, `parser-${run.model.replace(/[^\w.-]+/g, "_")}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    await writeFile(file, JSON.stringify({ ...run, scores }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.error(`Results: ${file}`);
  }
  if (opts.report) {
    // A committed report holds synthetic rows only; owner-supplied rows stay private.
    const synthetic = scored.map(({ run }) => {
      const cases = run.cases.filter((row) => row.provenance === "synthetic");
      return { run: { ...run, cases }, scores: score(cases) };
    });
    const header = [`# Parser evaluation: ${opts.report}`, "", `Code hash \`${runs[0]!.codeHash}\`, ${runs[0]!.createdAt.slice(0, 10)}. Synthetic corpus only. Regenerate with \`bun run eval -- --report ${opts.report}\`.`, ""];
    const file = join(here, "reports", `${opts.report}.md`);
    await mkdir(join(here, "reports"), { recursive: true });
    await writeFile(file, header.join("\n") + "\n" + markdown(synthetic, pricing));
    console.error(`Report: ${file}`);
  }
}

main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
