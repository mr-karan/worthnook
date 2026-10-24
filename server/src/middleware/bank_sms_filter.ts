import type { MiddlewareHandler } from "hono";

import type { AppEnv } from "../app.ts";
import { log } from "../log.ts";

/** Currency symbols in wide use; one beside a digit makes a message money-shaped for any household currency. */
const MONEY_SYMBOL = /[₹$€£¥₩₽₪₫฿]/;

// Alerts often append a "Never share OTP/PIN" footer, so only a delivered code beside the auth wording is rejected.
const AUTH_CODE =
  /\b(?:\d{4,8}\s+is\s+(?:(?:your|the)\s+)?(?:otp|one[\s-]?time password|verification code)|(?:otp|one[\s-]?time password|verification code)\s*(?:is|:)?\s*\d{4,8}|(?:otp|one[\s-]?time password|verification code)\b[^\n]{0,160}?\bis\s*:?\s*\d{4,8}|\d{4,8}\s+to\s+(?:authenticate|authori[sz]e|verify|complete))\b/i;

// Broad on purpose: a false positive costs one model call, a false negative silently drops a real transaction.
const BANK_LANGUAGE = new RegExp(
  "\\b(?:" +
    [
      "rs", "inr",
      "debit", "debited", "credit", "credited",
      "spent", "spend", "paid", "payment", "payments", "pay",
      "withdraw", "withdrawn", "withdrawal", "deposit", "deposited",
      "purchase", "purchased", "sent", "received", "receipt", "refund", "refunded", "reversed",
      "txn", "txns", "transaction", "transactions", "transfer", "transferred", "trf",
      "upi", "imps", "neft", "rtgs", "atm", "pos", "emi", "nach", "ecs",
      "autopay", "mandate", "autodebit", "si",
      "a\\/c", "ac", "acct", "account", "card", "wallet", "bank",
      "balance", "bal", "avl", "avbl", "available", "limit", "statement", "due",
      "ref", "refno", "utr",
    ].join("|") +
    ")s?\\b",
  "i",
);

/** Wording that says no money has moved yet. Each phrase counts only when no posted-money verb remains once it is removed. */
const NOT_POSTED: ReadonlyArray<[string, RegExp]> = [
  ["scheduled", /\bwill\s+(?:be\s+)?(?:auto[\s-]?)?debit(?:ed)?\b/gi],
  ["payment_request", /\bhas\s+requested\s+(?:a\s+)?payment\b/gi],
  ["declined", /\b(?:is|was|has\s+been)\s+declined\b/gi],
  ["mandate_setup", /\bauto\s*pay\s+activation\s+successful\b/gi],
  ["reward_points", /\breward\s+points?\s+credited\b/gi],
  ["refund_pending", /\brefund\b[^.\n]{0,60}?\bhas\s+been\s+initiated\b|\brefund\s+reference\s+number\b/gi],
];

const POSTED_MONEY =
  /\b(?:debited|credited|spent|paid|sent|withdrawn|received|refunded|reversed|deducted|charged|transferred|deposited)\b/i;

/** Names the fixed wording that proves a message moved no money: a scheduled debit, a request, a decline, a mandate, points or a refund still on its way. */
export function notPostedReason(body: string): string | null {
  for (const [reason, phrase] of NOT_POSTED) {
    const rest = body.replace(phrase, " ");
    if (rest !== body && !POSTED_MONEY.test(rest)) return reason;
  }
  return null;
}

/** Text a stranger can send reaches a paid model, so only text with a digit and a money or banking marker passes. */
export function looksLikeBankSms(body: string, currencyCode: string): boolean {
  if (!/\d/.test(body)) return false;
  if (MONEY_SYMBOL.test(body)) return true;
  if (BANK_LANGUAGE.test(body)) return true;
  return new RegExp(`\\b${currencyCode}\\b`, "i").test(body);
}

/** Answers non-bank text, codes and money that has not moved like a model-rejected message so a phone does not retry; decides only from fixed wording. */
export function bankSmsFilter(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let payload: unknown;
    try {
      // Hono caches the raw body, so the route still parses the same request.
      payload = await c.req.json();
    } catch {
      return next();
    }
    const body = (payload as { body?: unknown } | null)?.body;
    // Unknown fields belong to the strict route schema even when the message is discarded.
    if (payload && typeof payload === "object" && !Array.isArray(payload) &&
      Object.keys(payload).some((key) => !["sender", "body", "receivedAt", "parseHint", "capturedBy"].includes(key))) {
      return next();
    }
    const sender = (payload as { sender?: unknown } | null)?.sender;
    if (typeof body !== "string") return next();
    const reason = AUTH_CODE.test(body) ? "auth_code"
      : !looksLikeBankSms(body, c.get("config").defaultCurrency) ? "not_bank"
        : notPostedReason(body);
    if (reason === null) return next();

    // Never the message itself: an SMS carries account numbers and other PII.
    log.info("sms_prefilter_rejected", {
      sender: typeof sender === "string" ? sender : null,
      length: body.length,
      reason,
    });
    return c.json({ status: "not_a_txn", ignored: true });
  };
}
