// Compares models on the same lines and receipts, through the code the server runs.
//   WORTHNOOK_MODEL_API_KEY=… bun evals/run.ts deepseek/deepseek-v4.1-flash anthropic/claude-haiku-5.5 [--misses]
// Another provider than OpenRouter: also set WORTHNOOK_MODEL_BASE_URL.
import { UnsupportedForeignCurrencyError } from "../src/ai/currency.ts";
import { parseQuickEntry, type QuickEntryContext } from "../src/ai/quick_entry_parser.ts";
import { readReceipt } from "../src/ai/receipt_reader.ts";
import { loadConfig } from "../src/config.ts";
import { normalizePayeeKey } from "../src/transactions/payee_memory.ts";
import { type Case, type Expected, LINES, RECEIPTS, TODAY } from "./cases.ts";

const { WORTHNOOK_MODEL_API_KEY: apiKey, WORTHNOOK_MODEL_BASE_URL: baseUrl = "https://openrouter.ai/api/v1" } = process.env;
const models = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
const verbose = process.argv.includes("--misses");
if (!apiKey || !models.length) throw new Error("Set WORTHNOOK_MODEL_API_KEY and name at least one model");
const AT_ONCE = 8;

const names = (kind: string, list: string[], more = {}) => list.map(name => ({ id: `${kind}:${name}`, name, ...more }));
const categories = [
  ...names("c", ["Rent", "Electricity", "Phone & internet", "Subscriptions", "Insurance", "Household help", "Groceries", "Eating out", "Transport", "Fuel",
    "Shopping", "Entertainment", "Health", "Fitness", "Personal care", "Home", "Kids", "Pets", "Travel", "Gifts"]),
  ...names("c", ["Salary", "Other income"], { isIncome: true }),
];
// A year of a real household: a few well-known names, and many that say little.
const known: [string, string][] = [["Meghana Foods", "Eating out"], ["Third Wave Coffee", "Eating out"], ["Truffles", "Eating out"], ["Blinkit", "Groceries"],
  ["Apollo Pharmacy", "Health"], ["Landlord", "Rent"], ["Supertails", "Pets"], ["Cult.fit", "Fitness"], ["BESCOM", "Electricity"], ["Jio", "Phone & internet"]];
const filler = Array.from({ length: 220 }, (_, i): [string, string] => [`${["Sri", "New", "Royal", "City", "Green"][i % 5]} ${["Stores", "Traders", "Tiffins", "Motors", "Textiles", "Enterprises", "Clinic"][i % 7]} ${i + 1}`,
  ["Groceries", "Shopping", "Eating out", "Transport", "Shopping", "Home", "Health"][i % 7]!]);
const payees = [...known, ...filler].map(([name, category]) => ({ name, categoryId: `c:${category}` }));
const ledger: Omit<QuickEntryContext, "text"> = {
  today: TODAY, minorDigits: 2, currencyCode: "INR", categories, payees,
  accounts: [["HDFC Savings", "4821"], ["HDFC Millennia", "7730"], ["ICICI Coral", "4417"], ["SBI Savings", "9034"], ["Cash", null]].map(([name, last4]) => ({ id: `a:${name}`, name: name!, last4: last4 ?? null })),
  payeeKeys: new Set(payees.map(payee => normalizePayeeKey(payee.name)!)),
};

type Read = { amountCents: number | null; payeeName: string | null; categoryId: string | null; accountId: string | null; date: string; isIncome?: boolean } | "refused";

function misses(want: Expected, got: Read): string[] {
  if (want.refused || got === "refused") return want.refused && got === "refused" ? [] : [`refused ${got === "refused"}`];
  const any = <T>(value: T | T[]) => Array.isArray(value) ? value : [value];
  const wrong = (field: string, ok: boolean, value: unknown) => ok ? [] : [`${field} ${JSON.stringify(value)}`];
  return [
    ...want.amount === undefined ? [] : wrong("amount", got.amountCents === (want.amount === null ? null : Math.round(want.amount * 100)), got.amountCents),
    ...want.payee === undefined ? [] : wrong("payee", any(want.payee).some(name => normalizePayeeKey(name) === normalizePayeeKey(got.payeeName)), got.payeeName),
    ...want.category === undefined ? [] : wrong("category", any(want.category).some(name => (name && `c:${name}`) === got.categoryId), got.categoryId),
    ...want.account === undefined ? [] : wrong("account", (want.account && `a:${want.account}`) === got.accountId, got.accountId),
    ...want.date === undefined ? [] : wrong("date", want.date === got.date, got.date),
    ...want.income === undefined ? [] : wrong("income", want.income === got.isIncome, got.isIncome),
  ];
}

// The server logs each call as JSON with its time and tokens. Read them from there instead of measuring something else.
const calls: { latencyMs: number; promptTokens?: number; completionTokens?: number }[] = [];
const listen = (line: unknown) => {
  const entry = typeof line === "string" && line.includes('"ai_call"') ? JSON.parse(line) : null;
  if (entry) calls.push(entry);
};
console.log = console.warn = console.error = listen;
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((chunk: string) => (listen(String(chunk).trim()), true)) as typeof process.stdout.write;

const price = new Map(((await (await fetch("https://openrouter.ai/api/v1/models")).json()) as { data: { id: string; pricing: { prompt: string; completion: string } }[] }).data.map(model => [model.id, model.pricing]));
const base = { ...loadConfig(), modelApiKey: apiKey, modelBaseUrl: baseUrl, ai: { enabled: true }, modelTimeoutMs: 20_000 };
const at = (sorted: number[], share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
const say = (text: string) => { write(text + "\n"); };

for (const model of models) {
  calls.length = 0;
  const config = { ...base, modelId: model };
  const jobs = [
    ...LINES.map((item): [Case, () => Promise<Read>] => [item, () => parseQuickEntry(config, { ...ledger, text: item[0] })]),
    ...RECEIPTS.map((item): [Case, () => Promise<Read>] => [item, () => readReceipt(config, { ...ledger, text: item[0] })]),
  ];
  const results: { text: string; wrong: string[]; fields: number; failed: boolean }[] = [];
  const queue = [...jobs];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [[text, want], run] = job;
      let wrong: string[], failed = false;
      try {
        wrong = misses(want, await run().catch((error: unknown) => { if (error instanceof UnsupportedForeignCurrencyError) return "refused" as const; throw error; }));
      } catch (error) {
        failed = true;
        wrong = Object.keys(want).map(field => `${field} (failed)`);
        if (verbose) say(`  ! ${String(error).slice(0, 160)}`);
      }
      results.push({ text, wrong, fields: Object.keys(want).length, failed });
    }
  }));
  const times = calls.map(call => call.latencyMs).sort((a, b) => a - b);
  const sum = (key: "promptTokens" | "completionTokens") => calls.reduce((total, call) => total + (call[key] ?? 0), 0);
  const rate = price.get(model);
  const cost = rate ? (sum("promptTokens") * Number(rate.prompt) + sum("completionTokens") * Number(rate.completion)) / Math.max(1, calls.length) * 1000 : NaN;
  const fields = results.reduce((total, row) => total + row.fields, 0), wrong = results.reduce((total, row) => total + row.wrong.length, 0);
  const money = results.filter(row => row.wrong.some(miss => /^(amount|income|refused)/.test(miss))).length;
  say(`${model.padEnd(38)} all right ${results.filter(row => !row.wrong.length).length}/${results.length}  fields ${(100 * (1 - wrong / fields)).toFixed(1)}%  money wrong ${money}  failed ${results.filter(row => row.failed).length}`
    + `  p50 ${at(times, 0.5)} ms  p95 ${at(times, 0.95)} ms  calls ${calls.length}  tokens ${Math.round(sum("promptTokens") / calls.length)}+${Math.round(sum("completionTokens") / calls.length)}  $${cost.toFixed(3)} per 1,000`);
  if (verbose) for (const row of results.filter(row => row.wrong.length)) say(`  ${JSON.stringify(row.text.slice(0, 60))}: ${row.wrong.join(", ")}`);
}
process.exit(0);
