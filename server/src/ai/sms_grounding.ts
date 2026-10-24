import { dayDiff } from "../time.ts";

// Re-reads the raw SMS to check the model's answer. It reports, never repairs.

/** `ungrounded` means the text holds no evidence either way; `conflict` means the text says otherwise. */
export type GroundingVerdict = "grounded" | "ungrounded" | "conflict";

export interface SmsGrounding {
  /** The amount appears in the body, and is not an available balance/limit. */
  amount: GroundingVerdict;
  /** Debit vs credit is stated by the wording, not inferred. */
  direction: GroundingVerdict;
  /** The bank reference is a substring of the body, not invented. */
  bankRef: GroundingVerdict;
  /** A calendar and window check, not a textual one: banks write "16-Jul-26", the model returns "2026-07-16". */
  date: GroundingVerdict;
}

export interface AmountEvidence {
  /** Minor units at the household's decimal scale. */
  minorUnits: number;
  /** ISO code when a symbol/code sat next to the figure, else null. */
  currency: string | null;
  /** True when the surrounding words call it a balance or a limit. */
  isBalance: boolean;
}

const CURRENCY_BY_TOKEN: ReadonlyMap<string, string> = new Map([
  ["RS", "INR"],
  ["INR", "INR"],
  ["₹", "INR"],
  ["USD", "USD"],
  ["$", "USD"],
  ["EUR", "EUR"],
  ["€", "EUR"],
  ["GBP", "GBP"],
  ["£", "GBP"],
  ["JPY", "JPY"],
  ["¥", "JPY"],
]);

const MAGNITUDE: ReadonlyMap<string, number> = new Map([
  ["K", 1_000],
  ["L", 100_000],
  ["LAC", 100_000],
  ["LAKH", 100_000],
  ["LAKHS", 100_000],
  ["CR", 10_000_000],
  ["CRORE", 10_000_000],
  ["CRORES", 10_000_000],
]);

// Accepts western (123,456.78) and Indian (1,23,456.78) grouping.
const AMOUNT_RE =
  /(?:(RS|INR|USD|EUR|GBP|JPY)[.:\-]?\s*|([₹$€£¥])\s*)?(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,4})?|\d+(?:\.\d{1,4})?)(\s?)(K|L|LAC|LAKHS?|CR|CRORES?)?\b/gi;

// The balance figure a model grabs when it mistakes it for the spend.
const BALANCE_BEFORE = /(?:available|avbl|avail|avl|closing|current|total|credit|cr)?[\s.]*(?:balance|bal|limit)[\s.:\-]*(?:is)?[\s.:\-]*$/i;
const BALANCE_AFTER = /^[\s.,]*(?:is\s+)?(?:your\s+|the\s+)?(?:available|avbl|avail|avl)?\s*(?:balance|bal|limit)\b/i;

const CONTEXT_CHARS = 32;

/** A bare integer is not money (card tails, references, dates), so a figure needs a currency token, fraction, grouping or magnitude suffix. */
export function extractAmountEvidence(body: string, minorDigits: number): AmountEvidence[] {
  const found: AmountEvidence[] = [];
  for (const match of body.matchAll(AMOUNT_RE)) {
    const [whole, code, symbol, digits, gap, suffix] = match;
    const token = (code ?? symbol ?? "").toUpperCase();
    const currency = token === "" ? null : CURRENCY_BY_TOKEN.get(token) ?? null;
    const hasFraction = digits!.includes(".");
    const hasGrouping = digits!.includes(",");
    // A detached suffix ("Card 4904 L") counts only after a currency token.
    const magnitude = suffix && (gap === "" || currency !== null)
      ? MAGNITUDE.get(suffix.toUpperCase()) ?? 1
      : 1;
    const suffixIsEvidence = magnitude !== 1;
    if (currency === null && !hasFraction && !hasGrouping && !suffixIsEvidence) continue;
    const plain = Number(digits!.replace(/,/g, ""));
    if (!Number.isFinite(plain)) continue;
    const start = match.index ?? 0;
    const before = body.slice(Math.max(0, start - CONTEXT_CHARS), start);
    const after = body.slice(start + whole!.length, start + whole!.length + CONTEXT_CHARS);
    const isBalance = BALANCE_BEFORE.test(before) || BALANCE_AFTER.test(after);
    const push = (value: number) =>
      found.push({ minorUnits: Math.round(value * 10 ** minorDigits), currency, isBalance });
    push(plain * magnitude);
    // "Cr" is crore to one bank and credit to the next, so the plain reading stays acceptable.
    if (magnitude !== 1) push(plain);
  }
  return found;
}

/** `conflict` catches the model returning the available balance or limit as the amount. */
export function groundAmount(
  body: string,
  amountCents: number,
  currency: string,
  minorDigits: number,
): GroundingVerdict {
  const evidence = extractAmountEvidence(body, minorDigits)
    .filter((e) => e.currency === null || e.currency === currency);
  if (evidence.length === 0) return "ungrounded";
  if (evidence.some((e) => !e.isBalance && e.minorUnits === amountCents)) return "grounded";
  return "conflict";
}

// "debit" and "credit" are absent on purpose: "Debit Card" and "Credit Card" carry no direction.
const DEBIT_WORDS =
  /\b(debited|spent|withdrawn|withdrawal|deducted|charged|sent|paid\s+to|paid\s+at|payment\s+to|purchase\s+of|used\s+at|transferred\s+to)\b/i;
const CREDIT_WORDS =
  /\b(credited|received|deposited|refunded|refund|reversed|reversal|cashback|salary)\b/i;

const REFUND_WORDS = /\b(refund|refunded|reversal|reversed|cashback|cash\s*back|chargeback)\b/i;

/** Money back on an earlier spend; any other credit is income. */
export function textSaysRefund(body: string): boolean {
  return REFUND_WORDS.test(body);
}

/** Null when the text says both or neither; never assume a debit. */
export function textDirection(body: string): "debit" | "credit" | null {
  const debit = DEBIT_WORDS.test(body);
  const credit = CREDIT_WORDS.test(body);
  if (debit === credit) return null;
  return debit ? "debit" : "credit";
}

/** A year typo ("16-Jul-16" in a 2026 message) lands outside this window and would file the row in the wrong month. */
const PAST_DAYS = 400;
const FUTURE_DAYS = 2;

export function isPlausibleTransactionDate(date: string, receivedDate: string): boolean {
  const days = dayDiff(date, receivedDate);
  if (!Number.isFinite(days)) return false;
  return days <= FUTURE_DAYS && days >= -PAST_DAYS;
}
