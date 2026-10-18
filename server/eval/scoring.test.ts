import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import { chooseThresholds, corpusRow, recordedRun, scoreTask, statementExtractFixture, type RecordedRun } from "./scoring.ts";

const usage = { calls: 1, promptTokens: 1000, completionTokens: 100 };
const spend = { outcome: "transaction", amountCents: 30500, direction: "debit", date: "2026-08-14", payee: "Moonlit Cafe", category: ["Dining Out", "Coffee & Snacks"], kind: "purchase", bankRef: null } as const;
const draft = { status: "transaction", amountCents: 30500, direction: "debit", date: "2026-08-14", payee: " moonlit   CAFE ", account: null, category: "coffee & snacks", kind: "purchase", bankRef: null, confidence: 0.92 } as const;

function run(cases: unknown[]): RecordedRun {
  return recordedRun.parse({ version: 2, model: "fake-recorded", codeHash: "test", createdAt: "2026-08-15T00:00:00.000Z", cases });
}

describe("recorded-run scorer (no model)", () => {
  it("scores SMS fields, accepted alternatives, outcomes and the wrong-confident rate", () => {
    const scores = scoreTask("sms", run([
      { id: "right", task: "sms", provenance: "synthetic", latencyMs: 10, usage, expected: spend, prediction: draft },
      { id: "wrong-direction", task: "sms", provenance: "synthetic", latencyMs: 20, usage, expected: spend,
        prediction: { ...draft, direction: "credit", confidence: 0.95 } },
      { id: "wrong-category-only", task: "sms", provenance: "synthetic", latencyMs: 30, usage, expected: spend,
        prediction: { ...draft, category: "Groceries", confidence: 0.95 } },
      { id: "missed-spend", task: "sms", provenance: "synthetic", latencyMs: 40, usage, expected: spend, prediction: { status: "not_a_txn" } },
      { id: "otp", task: "sms", provenance: "synthetic", latencyMs: 50, usage, expected: { outcome: "not_a_txn" }, prediction: { status: "not_a_txn" } },
      { id: "otp-hallucinated", task: "sms", provenance: "synthetic", latencyMs: 60, usage, expected: { outcome: "not_a_txn" },
        prediction: { ...draft, amountCents: 481729, confidence: 0.99 } },
      { id: "usd", task: "sms", provenance: "synthetic", latencyMs: 70, usage, expected: { outcome: "foreign_currency" }, prediction: { status: "foreign_currency" } },
      { id: "usd-decode", task: "sms", provenance: "synthetic", latencyMs: 80, usage: { calls: 0, promptTokens: 0, completionTokens: 0 },
        expected: { outcome: "foreign_currency" }, prediction: { status: "decode_failure" } },
    ]).cases);
    expect(scores.fields.payee).toEqual({ correct: 3, total: 4, accuracy: 0.75 });
    expect(scores.fields.direction).toEqual({ correct: 2, total: 4, accuracy: 0.5 });
    expect(scores.fields.category).toEqual({ correct: 2, total: 4, accuracy: 0.5 });
    expect(scores.exact).toEqual({ correct: 3, total: 8, accuracy: 3 / 8 });
    // A wrong category alone does not make a confident draft wrong; a wrong
    // direction and a hallucinated OTP spend do.
    expect(scores.wrongConfident).toEqual({ count: 2, confident: 4, rate: 2 / 8 });
    expect(scores.notATransaction).toEqual({ truePositive: 1, falsePositive: 1, falseNegative: 1, precision: 0.5, recall: 0.5 });
    expect(scores.foreignCurrency).toEqual({ correct: 1, total: 2, accuracy: 0.5 });
    expect(scores.decodeFailure).toEqual({ count: 1, rate: 1 / 8 });
    expect(scores.latencyMs).toEqual({ p50: 40, p95: 80 });
    expect(scores.tokensPerCase).toEqual({ prompt: 1000, completion: 100 });
    expect(scores.calibration[3]).toEqual({ bucket: "[0.9, 1]", correct: 2, total: 4, accuracy: 0.5 });
    expect(scores.misses.map((miss) => miss.id)).toEqual(["wrong-direction", "wrong-category-only", "missed-spend", "otp-hallucinated", "usd-decode"]);
  });

  it("scores Quick Entry accounts as hints and a refused foreign amount as right", () => {
    const expected = { outcome: "transaction", amountCents: 34000, direction: "debit", date: "2026-08-14", payee: "Swiggy", account: "HDFC Millennia", category: "Dining Out" };
    const scores = scoreTask("quickEntry", run([
      { id: "account-missed", task: "quickEntry", provenance: "synthetic", latencyMs: 1, usage, expected,
        prediction: { ...draft, amountCents: 34000, payee: "Swiggy", category: "Dining Out", account: null, confidence: 0.95 } },
      { id: "usd", task: "quickEntry", provenance: "synthetic", latencyMs: 1, usage, expected: { outcome: "foreign_currency" }, prediction: { status: "foreign_currency" } },
    ]).cases);
    expect(scores.fields.account).toEqual({ correct: 0, total: 1, accuracy: 0 });
    expect(scores.wrongConfident.count).toBe(0);
    expect(scores.foreignCurrency).toEqual({ correct: 1, total: 1, accuracy: 1 });
    expect(scores.notATransaction).toBeUndefined();
  });

  it("counts a confident wrong category, and an abstention as right only when null is expected", () => {
    const scores = scoreTask("categorise", run([
      { id: "p2p", task: "categorise", provenance: "synthetic", latencyMs: 1, usage, expected: { category: null }, prediction: { status: "category", category: null, confidence: 0 } },
      { id: "p2p-guessed", task: "categorise", provenance: "synthetic", latencyMs: 1, usage, expected: { category: null }, prediction: { status: "category", category: "Shopping", confidence: 0.9 } },
      { id: "fuel", task: "categorise", provenance: "synthetic", latencyMs: 1, usage, expected: { category: "Transport" }, prediction: { status: "category", category: null, confidence: 0 } },
    ]).cases);
    expect(scores.fields).toEqual({ category: { correct: 1, total: 3, accuracy: 1 / 3 } });
    expect(scores.wrongConfident).toEqual({ count: 1, confident: 1, rate: 1 / 3 });
    expect(scores.calibration[0]).toEqual({ bucket: "[0, 0.5)", correct: 1, total: 2, accuracy: 0.5 });
    expect(scores.notATransaction).toBeUndefined();
  });

  it("chooses the most accurate review thresholds within a wrong-suggestion budget", () => {
    const decided = (id: string, expected: string | null, category: string | null, confidence: number, margin: number) => ({
      id, task: "statementRow", provenance: "synthetic", latencyMs: 1, usage, expected: { category: expected },
      prediction: { status: "category", category, confidence, margin },
    });
    const cases = run([
      decided("sure-right", "Groceries", "Groceries", 0.95, 0.9),
      decided("sure-right-2", "Transport", "Transport", 0.9, 0.8),
      decided("close-wrong", "Groceries", "Dining Out", 0.5, 0.05),
      decided("p2p-guess", null, "Shopping", 0.7, 0.5),
    ]).cases;
    // Hiding the P2P guess needs p above 0.7, which also hides the close call.
    expect(chooseThresholds(cases, 0)).toEqual({ minProbability: 0.75, minMargin: 0, accuracy: 0.75, wrongShown: 0, coverage: 2 / 3 });
    // With the P2P guess at p 0.95, only a margin above 0.5 could hide it, and none is swept that high.
    const confidentGuess = run([...cases.slice(0, 3), decided("p2p-sure", null, "Shopping", 0.95, 0.9)]).cases;
    expect(chooseThresholds(confidentGuess, 0)).toBeNull();
    expect(chooseThresholds(confidentGuess, 0.25)).toEqual({ minProbability: 0, minMargin: 0.1, accuracy: 0.5, wrongShown: 0.25, coverage: 2 / 3 });
  });

  it("returns null metrics for empty denominators and rejects malformed rows", () => {
    const empty = scoreTask("quickEntry", []);
    expect(empty.decodeFailure.rate).toBeNull();
    expect(empty.wrongConfident.rate).toBeNull();
    expect(empty.latencyMs).toEqual({ p50: null, p95: null });
    expect(recordedRun.safeParse({ ...run([]), version: 1 }).success).toBe(false);
    expect(corpusRow.safeParse({ id: "x", task: "sms", provenance: "synthetic", sender: "s", body: "b", receivedAt: 0,
      expected: { ...spend, kind: "p2p" } }).success).toBe(false);
  });

  it("loads the committed corpus and statement extraction fixtures", () => {
    const lines = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const corpus = lines("./corpus.jsonl").map((row) => corpusRow.parse(row));
    expect(new Set(corpus.map((row) => row.id)).size).toBe(corpus.length);
    for (const fixture of lines("./statement_extract.jsonl").map((row) => statementExtractFixture.parse(row))) {
      // Each expected row's balance follows from the previous one.
      fixture.expected.forEach((row, index) => {
        const previous = fixture.expected[index - 1];
        if (previous?.balanceCents != null && row.balanceCents !== null) expect(row.balanceCents).toBe(previous.balanceCents + row.amountCents);
      });
    }
  });
});
