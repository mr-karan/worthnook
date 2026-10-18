// Condition evaluation. Conditions are pure and total: they never throw, and a malformed value or
// unknown op is "no match", so one bad rule cannot wedge the engine or crash ingest. Money is
// integer minor units; dates are YYYY-MM-DD text.

import { log } from "../log.ts";

/** The subset of a transaction the engine reads and writes; callers pass a partial (SMS drafts have no accountId). */
export interface TxnLike {
  accountId?: string | null;
  categoryId?: string | null;
  payeeName?: string | null;
  amountCents?: number | null;
  date?: string | null;
  notes?: string | null;
  smsBody?: string | null;
}

export type MatchMode = "all" | "any";
export type Stage = "pre" | "main" | "post";

export interface Condition {
  field: string;
  op: string;
  value?: unknown;
}

/** The JSON in `rules.trigger_payload`: only the match mode and conditions; stage and priority are columns. */
export interface TriggerPayload {
  match?: MatchMode;
  conditions: Condition[];
}

function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asArray(v: unknown): unknown[] | null {
  return Array.isArray(v) ? v : null;
}

// Guardrails for user-authored regex on the SMS ingest hot path: catastrophic backtracking or a
// long subject can pin the event loop, so reject long patterns and cap input length. A rejected
// pattern is a no-match.
const MAX_REGEX_PATTERN_LENGTH = 256;
const MAX_REGEX_INPUT_LENGTH = 4096;
let loggedOverlongPattern = false;

function compileRegex(pattern: string): RegExp | null {
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    // Log once so a bad rule is diagnosable without flooding ingest logs.
    if (!loggedOverlongPattern) {
      loggedOverlongPattern = true;
      log.warn("rules_pattern_too_long", { maxLength: MAX_REGEX_PATTERN_LENGTH });
    }
    return null;
  }
  try {
    return new RegExp(pattern, "i");
  } catch {
    return null;
  }
}

function safeRegexTest(pattern: string, input: string): boolean {
  return compileRegex(pattern)?.test(input.slice(0, MAX_REGEX_INPUT_LENGTH)) ?? false;
}

function evalPayee(op: string, value: unknown, txn: TxnLike): boolean {
  // Case-insensitive. A null payee is the empty string so `isNot`/`matches` stay well-defined.
  const name = (txn.payeeName ?? "").toLowerCase();
  switch (op) {
    case "is": {
      const v = asString(value);
      return v !== null && name === v.toLowerCase();
    }
    case "isNot": {
      const v = asString(value);
      return v === null || name !== v.toLowerCase();
    }
    case "contains": {
      const v = asString(value);
      return v !== null && name.includes(v.toLowerCase());
    }
    case "oneOf": {
      const arr = asArray(value);
      if (!arr) return false;
      return arr.some((x) => {
        const s = asString(x);
        return s !== null && name === s.toLowerCase();
      });
    }
    case "matches": {
      const v = asString(value);
      if (v === null) return false;
      return safeRegexTest(v, txn.payeeName ?? "");
    }
    default:
      return false;
  }
}

function evalText(op: string, value: unknown, actual: string | null | undefined): boolean {
  const text = actual ?? "";
  const lower = text.toLowerCase();
  switch (op) {
    case "is":
      return typeof value === "string" && lower === value.toLowerCase();
    case "isNot":
      return typeof value === "string" && lower !== value.toLowerCase();
    case "contains":
      return typeof value === "string" && lower.includes(value.toLowerCase());
    case "oneOf":
      return Array.isArray(value) && value.some((item) => typeof item === "string" && lower === item.toLowerCase());
    case "matches":
      if (typeof value !== "string") return false;
      return safeRegexTest(value, text);
    default:
      return false;
  }
}

function evalAmount(op: string, value: unknown, txn: TxnLike): boolean {
  const amt = asNumber(txn.amountCents);
  if (amt === null) return false;
  switch (op) {
    case "inflow":
      return amt > 0;
    case "outflow":
      return amt < 0;
    case "is": {
      const v = asNumber(value);
      return v !== null && amt === v;
    }
    case "gt": {
      const v = asNumber(value);
      return v !== null && amt > v;
    }
    case "lt": {
      const v = asNumber(value);
      return v !== null && amt < v;
    }
    case "isapprox": {
      // Within ±7.5% of the target magnitude (boundary inclusive).
      const v = asNumber(value);
      if (v === null) return false;
      const tolerance = Math.abs(v) * 0.075;
      return Math.abs(amt - v) <= tolerance;
    }
    case "between": {
      const arr = asArray(value);
      if (!arr || arr.length < 2) return false;
      const lo = asNumber(arr[0]);
      const hi = asNumber(arr[1]);
      if (lo === null || hi === null) return false;
      return amt >= lo && amt <= hi;
    }
    default:
      return false;
  }
}

function evalDate(op: string, value: unknown, txn: TxnLike): boolean {
  const date = asString(txn.date);
  if (date === null || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  switch (op) {
    case "is": {
      const v = asString(value);
      return v !== null && date === v;
    }
    case "month": {
      const v = asNumber(value);
      return v !== null && Number(date.slice(5, 7)) === v;
    }
    case "year": {
      const v = asNumber(value);
      return v !== null && Number(date.slice(0, 4)) === v;
    }
    default:
      return false;
  }
}

// account / category are id fields: exact (case-sensitive) match.
function evalId(field: string, op: string, value: unknown, txn: TxnLike): boolean {
  const actual = field === "account" ? txn.accountId : txn.categoryId;
  if (actual == null) return false;
  switch (op) {
    case "is": {
      const v = asString(value);
      return v !== null && actual === v;
    }
    case "oneOf": {
      const arr = asArray(value);
      if (!arr) return false;
      return arr.some((x) => asString(x) === actual);
    }
    default:
      return false;
  }
}

export function evalCondition(cond: Condition, txn: TxnLike): boolean {
  if (!cond || typeof cond.field !== "string" || typeof cond.op !== "string") {
    return false;
  }
  switch (cond.field) {
    case "payee":
      return evalPayee(cond.op, cond.value, txn);
    case "smsBody":
      return evalText(cond.op, cond.value, txn.smsBody);
    case "amount":
      return evalAmount(cond.op, cond.value, txn);
    case "date":
      return evalDate(cond.op, cond.value, txn);
    case "account":
    case "category":
      return evalId(cond.field, cond.op, cond.value, txn);
    default:
      return false;
  }
}

/** `match=all` (default) requires every condition, `any` at least one. An empty list matches under "all" and not under "any". */
export function matchesConditions(trigger: TriggerPayload, txn: TxnLike): boolean {
  const conditions = Array.isArray(trigger?.conditions) ? trigger.conditions : [];
  if (trigger?.match === "any") {
    return conditions.some((c) => evalCondition(c, txn));
  }
  return conditions.every((c) => evalCondition(c, txn));
}

export function compileConditions(trigger: TriggerPayload): (txn: TxnLike) => boolean {
  const conditions = trigger.conditions.map(condition => {
    if (condition.op !== "matches" || !["payee", "smsBody"].includes(condition.field)) {
      return (txn: TxnLike) => evalCondition(condition, txn);
    }
    const regex = typeof condition.value === "string" ? compileRegex(condition.value) : null;
    return (txn: TxnLike) => {
      const text = condition.field === "payee" ? txn.payeeName : txn.smsBody;
      return regex?.test((text ?? "").slice(0, MAX_REGEX_INPUT_LENGTH)) ?? false;
    };
  });
  return trigger.match === "any"
    ? txn => conditions.some(matches => matches(txn))
    : txn => conditions.every(matches => matches(txn));
}
