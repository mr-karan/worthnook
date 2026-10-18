import { z } from "zod";

/** One answer, or several a careful reader could defend. */
const accepted = <T extends z.ZodType>(value: T) => z.union([value, z.array(value).min(1)]);
const category = z.string().nullable();
const direction = z.enum(["debit", "credit"]);
const kind = z.enum(["purchase", "income", "card_payment", "refund", "transfer"]);
const draft = z.strictObject({
  outcome: z.literal("transaction"),
  amountCents: z.number().int().nonnegative(),
  direction,
  date: z.string().nullable(),
  payee: accepted(z.string().nullable()),
  category: accepted(category),
});
// The server refuses to draft an amount it would have to convert.
const foreignCurrency = z.strictObject({ outcome: z.literal("foreign_currency") });
const smsExpected = z.discriminatedUnion("outcome", [
  draft.extend({ date: z.string(), kind: accepted(kind), bankRef: z.string().nullable() }),
  z.strictObject({ outcome: z.literal("not_a_txn") }),
  foreignCurrency,
]);
const quickExpected = z.discriminatedUnion("outcome", [draft.extend({ account: accepted(z.string().nullable()) }), foreignCurrency]);
const categoriseExpected = z.strictObject({ category: accepted(category) });
const accountKind = z.enum(["checking", "savings", "credit_card", "cash", "wallet"]);

export const corpusRow = z.discriminatedUnion("task", [
  z.object({ id: z.string().min(1), task: z.literal("sms"), provenance: z.string().min(1), sender: z.string(), body: z.string(), receivedAt: z.number().int(), expected: smsExpected }),
  z.object({ id: z.string().min(1), task: z.literal("quickEntry"), provenance: z.string().min(1), text: z.string(), today: z.string(), expected: quickExpected }),
  z.object({ id: z.string().min(1), task: z.literal("categorise"), provenance: z.string().min(1), payee: z.string(), notes: z.string().nullable(), amountCents: z.number().int().refine((n) => n !== 0), expected: categoriseExpected }),
  // A statement line as an agent hands it over before any payee cleanup:
  // the bank's narration is the payee.
  z.object({ id: z.string().min(1), task: z.literal("statementRow"), provenance: z.string().min(1), narration: z.string(), amountCents: z.number().int().refine((n) => n !== 0), accountKind, expected: categoriseExpected }),
]);
export type CorpusRow = z.infer<typeof corpusRow>;
export type Task = CorpusRow["task"];

/// Fixtures for statement file extraction (`statement_extract.jsonl`).
export const statementExtractFixture = z.strictObject({
  id: z.string().min(1),
  provenance: z.string().min(1),
  bank: z.string().min(1),
  accountKind,
  text: z.string().min(1),
  expected: z.array(z.strictObject({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    narration: z.string().min(1),
    amountCents: z.number().int().refine((n) => n !== 0),
    balanceCents: z.number().int().nullable(),
    payee: z.string().nullable(),
  })).min(1),
});

const confidence = z.number().min(0).max(1);
export const prediction = z.discriminatedUnion("status", [
  z.object({ status: z.literal("transaction"), amountCents: z.number().int(), direction, date: z.string().nullable(), payee: z.string().nullable(), account: z.string().nullable(), category, kind: kind.nullable(), bankRef: z.string().nullable(), confidence }),
  // `margin` is the lead over the runner-up, reported by decision models only.
  z.object({ status: z.literal("category"), category, confidence, margin: z.number().min(0).max(1).optional() }),
  z.object({ status: z.literal("not_a_txn") }),
  z.object({ status: z.literal("foreign_currency") }),
  z.object({ status: z.literal("decode_failure") }),
  z.object({ status: z.literal("timeout") }),
]);
export type Prediction = z.infer<typeof prediction>;
const usage = z.object({ calls: z.number().int().nonnegative(), decisionCalls: z.number().int().nonnegative().default(0), promptTokens: z.number().int().nonnegative(), completionTokens: z.number().int().nonnegative(), costUsd: z.number().nonnegative().nullable().default(null) });
export type Usage = z.infer<typeof usage>;
const recordedBase = { id: z.string(), provenance: z.string(), prediction, latencyMs: z.number().nonnegative(), usage, error: z.string().optional() };
export const recordedCase = z.discriminatedUnion("task", [
  z.object({ ...recordedBase, task: z.literal("sms"), expected: smsExpected }),
  z.object({ ...recordedBase, task: z.literal("quickEntry"), expected: quickExpected }),
  z.object({ ...recordedBase, task: z.literal("categorise"), expected: categoriseExpected }),
  z.object({ ...recordedBase, task: z.literal("statementRow"), expected: categoriseExpected }),
]);
export type RecordedCase = z.infer<typeof recordedCase>;
export const recordedRun = z.object({ version: z.literal(2), model: z.string(), codeHash: z.string(), createdAt: z.string(), cases: z.array(recordedCase) });
export type RecordedRun = z.infer<typeof recordedRun>;

type Count = { correct: number; total: number; accuracy: number | null };
const FIELDS = ["amountCents", "direction", "date", "payee", "account", "category", "kind", "bankRef"] as const;
type Field = typeof FIELDS[number];
/** Fields a confident SMS or Quick Entry answer vouches for. Account and category are hints with their own resolution. */
const DRAFT_FIELDS: readonly Field[] = ["amountCents", "direction", "date", "payee", "kind", "bankRef"];
/** Confidence at or above this is "sure"; a wrong answer here is the costly kind. */
export const CONFIDENT = 0.9;

export interface TaskScores {
  cases: number;
  fields: Partial<Record<Field, Count>>;
  /** Cases where every scored field matched (SMS: also the right outcome). */
  exact: Count;
  /** Answers at confidence >= CONFIDENT that were wrong, over all cases of the task. */
  wrongConfident: { count: number; confident: number; rate: number | null };
  notATransaction?: { truePositive: number; falsePositive: number; falseNegative: number; precision: number | null; recall: number | null };
  foreignCurrency?: Count;
  decodeFailure: { count: number; rate: number | null };
  timeouts: number;
  latencyMs: { p50: number | null; p95: number | null };
  tokensPerCase: { prompt: number | null; completion: number | null };
  /** Mean billed cost per case, when the provider reported one for every measured case. */
  costPerCase: number | null;
  chatCalls: number;
  decisionCalls: number;
  calibration: { bucket: string; correct: number; total: number; accuracy: number | null }[];
  /** Case ids and the fields they missed, for reading a run. */
  misses: { id: string; fields: string[] }[];
}

const ratio = (num: number, den: number): number | null => den ? num / den : null;
const normalized = (value: string): string => value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-IN");
function matches(predicted: unknown, expected: unknown): boolean {
  const options = Array.isArray(expected) ? expected : [expected];
  return options.some((option) => typeof option === "string" && typeof predicted === "string"
    ? normalized(option) === normalized(predicted)
    : option === predicted);
}
const percentile = (sorted: number[], q: number): number | null => sorted.length ? sorted[Math.ceil(q * sorted.length) - 1]! : null;
const asCount = (value: { correct: number; total: number }): Count => ({ ...value, accuracy: ratio(value.correct, value.total) });

/** Scores one task. Failures count as wrong on every field the case expects. */
export function scoreTask(task: Task, cases: readonly RecordedCase[]): TaskScores {
  const rows = cases.filter((row) => row.task === task);
  const fields: readonly Field[] = task === "categorise" || task === "statementRow" ? ["category"]
    : task === "quickEntry" ? ["amountCents", "direction", "date", "payee", "account", "category"]
    : ["amountCents", "direction", "date", "payee", "category", "kind", "bankRef"];
  const counters = new Map<Field, { correct: number; total: number }>(fields.map((field) => [field, { correct: 0, total: 0 }]));
  const buckets = [
    { bucket: "[0, 0.5)", min: 0, max: 0.5, correct: 0, total: 0 },
    { bucket: "[0.5, 0.7)", min: 0.5, max: 0.7, correct: 0, total: 0 },
    { bucket: "[0.7, 0.9)", min: 0.7, max: CONFIDENT, correct: 0, total: 0 },
    { bucket: "[0.9, 1]", min: CONFIDENT, max: 1.01, correct: 0, total: 0 },
  ];
  const exact = { correct: 0, total: 0 }, foreign = { correct: 0, total: 0 };
  let truePositive = 0, falsePositive = 0, falseNegative = 0, failures = 0, timeouts = 0, wrongConfident = 0, confident = 0;
  const misses: TaskScores["misses"] = [];
  for (const row of rows) {
    const predicted = row.prediction;
    if (predicted.status === "decode_failure") failures++;
    if (predicted.status === "timeout") timeouts++;
    const missed: string[] = [];
    let vouched = true;
    const expected: Partial<Record<Field, unknown>> | null = !("outcome" in row.expected) || row.expected.outcome === "transaction"
      ? row.expected : null;
    if ("outcome" in row.expected && row.expected.outcome !== "transaction") {
      const outcome = row.expected.outcome;
      if (outcome === "not_a_txn") {
        if (predicted.status === "not_a_txn") truePositive++;
        else falseNegative++;
      } else {
        foreign.total++;
        if (predicted.status === "foreign_currency") foreign.correct++;
      }
      if (predicted.status !== outcome) missed.push(`outcome:${predicted.status}`);
    } else {
      if (row.task === "sms" && predicted.status === "not_a_txn") falsePositive++;
      for (const field of fields) {
        const count = counters.get(field)!;
        count.total++;
        const value = predicted.status === "transaction" || predicted.status === "category" ? (predicted as Partial<Record<Field, unknown>>)[field] : undefined;
        if (value !== undefined && matches(value, expected?.[field])) count.correct++;
        else {
          missed.push(predicted.status === "transaction" || predicted.status === "category" ? field : `outcome:${predicted.status}`);
          if (fields.length === 1 || DRAFT_FIELDS.includes(field)) vouched = false;
        }
      }
    }
    exact.total++;
    const outcomeMissed = missed.some((miss) => miss.startsWith("outcome:"));
    if (!missed.length) exact.correct++;
    else misses.push({ id: row.id, fields: [...new Set(missed)] });
    if (predicted.status === "transaction" || predicted.status === "category") {
      const right = vouched && !outcomeMissed;
      const bucket = buckets.find((b) => predicted.confidence >= b.min && predicted.confidence < b.max)!;
      bucket.total++;
      if (right) bucket.correct++;
      if (predicted.confidence >= CONFIDENT) {
        confident++;
        if (!right) wrongConfident++;
      }
    }
  }
  const latencies = rows.map((row) => row.latencyMs).sort((a, b) => a - b);
  const tokens = (key: "promptTokens" | "completionTokens") => {
    const measured = rows.filter((row) => row.usage.calls + row.usage.decisionCalls > 0);
    return measured.length ? Math.round(measured.reduce((sum, row) => sum + row.usage[key], 0) / measured.length) : null;
  };
  return {
    cases: rows.length,
    fields: Object.fromEntries([...counters].map(([field, count]) => [field, asCount(count)])),
    exact: asCount(exact),
    wrongConfident: { count: wrongConfident, confident, rate: ratio(wrongConfident, rows.length) },
    ...(task === "sms" ? {
      notATransaction: { truePositive, falsePositive, falseNegative, precision: ratio(truePositive, truePositive + falsePositive), recall: ratio(truePositive, truePositive + falseNegative) },
    } : {}),
    ...(task === "sms" || task === "quickEntry" ? { foreignCurrency: asCount(foreign) } : {}),
    decodeFailure: { count: failures, rate: ratio(failures, rows.length) },
    timeouts,
    latencyMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) },
    tokensPerCase: { prompt: tokens("promptTokens"), completion: tokens("completionTokens") },
    costPerCase: (() => {
      const measured = rows.filter((row) => row.usage.calls + row.usage.decisionCalls > 0);
      return measured.length && measured.every((row) => row.usage.costUsd !== null)
        ? measured.reduce((sum, row) => sum + (row.usage.costUsd ?? 0), 0) / measured.length : null;
    })(),
    chatCalls: rows.reduce((sum, row) => sum + row.usage.calls, 0),
    decisionCalls: rows.reduce((sum, row) => sum + row.usage.decisionCalls, 0),
    calibration: buckets.map(({ bucket, correct, total }) => ({ bucket, correct, total, accuracy: ratio(correct, total) })),
    misses,
  };
}

export function score(cases: readonly RecordedCase[]): Partial<Record<Task, TaskScores>> {
  const tasks = [...new Set(cases.map((row) => row.task))];
  return Object.fromEntries(tasks.map((task) => [task, scoreTask(task, cases)]));
}

export interface ThresholdChoice {
  minProbability: number;
  minMargin: number;
  /** Shown right, plus abstained where no category was expected, over all cases. */
  accuracy: number;
  /** Wrong categories shown to a person, over all cases. */
  wrongShown: number;
  /** Share of cases that expect a category and got the right one shown. */
  coverage: number;
}

/**
 * Review thresholds for a categoriser: a suggestion is shown only when its
 * probability is at least `minProbability` and it leads the runner-up by at
 * least `minMargin`; otherwise the row is left for a person. Returns the most
 * accurate pair whose wrong-shown rate stays within `maxWrongShown`. Chat
 * models report no margin, so only their confidence is swept.
 */
export function chooseThresholds(cases: readonly RecordedCase[], maxWrongShown: number): ThresholdChoice | null {
  // Every row counts: a failed answer shows nothing, which is right only where no category was expected.
  const rows = cases.filter((row) => row.task === "categorise" || row.task === "statementRow");
  if (!rows.length) return null;
  const steps = (max: number) => Array.from({ length: Math.round(max / 0.05) + 1 }, (_, index) => Math.round(index * 5) / 100);
  const hasMargin = rows.some((row) => row.prediction.status === "category" && row.prediction.margin !== undefined);
  if (!rows.some((row) => row.prediction.status === "category")) return null;
  let best: ThresholdChoice | null = null;
  for (const minProbability of steps(0.95)) {
    for (const minMargin of hasMargin ? steps(0.5) : [0]) {
      let right = 0, wrong = 0, covered = 0, expectingCategory = 0;
      for (const row of rows) {
        if (!("category" in row.expected)) continue;
        const expected = row.expected.category;
        const nullAllowed = Array.isArray(expected) ? expected.includes(null) : expected === null;
        if (!nullAllowed) expectingCategory++;
        const predicted = row.prediction;
        const shown = predicted.status === "category" && predicted.category !== null && predicted.confidence >= minProbability && (predicted.margin ?? 1) >= minMargin;
        if (!shown) { if (nullAllowed) right++; continue; }
        if (predicted.status === "category" && matches(predicted.category, expected)) { right++; if (!nullAllowed) covered++; } else wrong++;
      }
      const choice = { minProbability, minMargin, accuracy: right / rows.length, wrongShown: wrong / rows.length, coverage: expectingCategory ? covered / expectingCategory : 0 };
      if (choice.wrongShown <= maxWrongShown && (!best || choice.accuracy > best.accuracy)) best = choice;
    }
  }
  return best;
}
