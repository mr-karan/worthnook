import { categoriseWithModel, decideCategories } from "../src/ai/category_suggestions.ts";
import { UnsupportedForeignCurrencyError } from "../src/ai/currency.ts";
import { parseQuickEntry } from "../src/ai/quick_entry_parser.ts";
import { parseSms } from "../src/ai/sms_parser.ts";
import type { AppConfig } from "../src/config.ts";
import { LlmOutputError } from "../src/llm/client.ts";
import { accountName, categoryName, evalAccounts, evalCategories } from "./ledger.ts";
import type { CorpusRow, Prediction } from "./scoring.ts";

/// One corpus row through the production function that serves it. The
/// result cache hashes this file, so any change here re-runs the model.
export async function predict(row: CorpusRow, config: AppConfig): Promise<{ prediction: Prediction; error?: string }> {
  if (row.task === "sms") {
    const parsed = await parseSms(config, { sender: row.sender, body: row.body, receivedAt: row.receivedAt, categories: evalCategories, householdNames: [] });
    if (parsed.status === "not_a_txn") return { prediction: { status: "not_a_txn" } };
    if (parsed.status === "parse_failed") {
      // parseSms reports a refused foreign amount as parse_failed, the right answer for a foreign-only SMS.
      const foreign = parsed.error?.startsWith("foreign currency amount");
      return { prediction: { status: foreign ? "foreign_currency" : "decode_failure" }, error: parsed.error };
    }
    const candidate = parsed.candidate!;
    return { prediction: {
      status: "transaction", amountCents: candidate.amountCents, direction: candidate.isIncome ? "credit" : "debit",
      date: candidate.date, payee: candidate.payee, account: null, category: categoryName(candidate.categoryId),
      kind: candidate.kind, bankRef: candidate.bankRef, confidence: candidate.confidence,
    } };
  }
  if (row.task === "quickEntry") {
    let parsed;
    try {
      parsed = await parseQuickEntry(config, { text: row.text, today: row.today, minorDigits: config.currencyMinorDigits, accounts: evalAccounts, categories: evalCategories, payees: [] });
    } catch (error) {
      // Quick Entry refuses a foreign amount by throwing; the route answers 422.
      if (error instanceof UnsupportedForeignCurrencyError) return { prediction: { status: "foreign_currency" }, error: error.message };
      throw error;
    }
    return { prediction: {
      status: "transaction", amountCents: parsed.amountCents, direction: parsed.isIncome ? "credit" : "debit", date: parsed.date,
      payee: parsed.payeeName, account: accountName(parsed.accountId), category: categoryName(parsed.categoryId),
      kind: null, bankRef: null, confidence: parsed.confidence,
    } };
  }
  const input = row.task === "categorise" ? {
    transactionId: row.id, payee: row.payee, notes: row.notes, amountCents: row.amountCents,
    accountKind: null, date: "2026-08-15", examples: [], corrections: [],
  } : {
    transactionId: row.id, payee: row.narration, notes: null, amountCents: row.amountCents,
    accountKind: row.accountKind, date: "2026-08-15", examples: [], corrections: [],
  };
  if (config.decisions) {
    // Raw decision answers, before review thresholds: the scorer sweeps them.
    const decision = (await decideCategories(config, evalCategories, [input])).get(row.id);
    if (!decision) throw new LlmOutputError("decision call failed");
    return { prediction: { status: "category", category: categoryName(decision.categoryId), confidence: decision.probability, margin: decision.margin } };
  }
  const result = await categoriseWithModel(config, evalCategories, [input]);
  const suggestion = result.suggestions.find((item) => item.transactionId === row.id);
  return { prediction: { status: "category", category: categoryName(suggestion?.categoryId), confidence: suggestion?.confidence ?? 0 } };
}
