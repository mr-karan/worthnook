import type { TransactionUpdate } from "@/api/transactions";

import { ApiError } from "./api";
import { formatPeriodDate } from "@/pages/overview/periodDates";
import { fmtCents } from "./money";
import { sameTags } from "./tags";
import type { Transaction } from "./types";

/** The entry as someone else left it, or null when the error is about something else. */
export function changedElsewhere(error: unknown): { transaction: Transaction; changedBy: string | null } | null {
  if (!(error instanceof ApiError) || error.details?.code !== "transaction_changed") return null;
  const { transaction, changedBy } = error.details as { transaction: Transaction; changedBy?: string | null };
  return { transaction, changedBy: changedBy ?? null };
}

const same = (a: unknown, b: unknown) => Array.isArray(a) && Array.isArray(b) ? sameTags(a, b) : a === b;

/** The fields this edit would put back to something other than what they were changed to meanwhile. */
export const clashes = (patch: TransactionUpdate, base: Transaction, now: Transaction) =>
  (Object.keys(patch) as (keyof TransactionUpdate)[]).filter((field) => !same(now[field], base[field]) && !same(now[field], patch[field]));

/** "Asha changed the amount to ₹500 while you were editing." */
export function conflictTitle(changedBy: string | null, changes: string): string {
  return changedBy === "You" ? `You changed ${changes} in another window.` : `${changedBy ?? "Someone"} changed ${changes} while you were editing.`;
}

interface Names { category: (id: string) => string | null; account: (id: string) => string }

export function changesText(fields: (keyof TransactionUpdate)[], now: Transaction, { category, account }: Names): string {
  const text: Record<keyof TransactionUpdate, () => string> = {
    amountCents: () => `the amount to ${fmtCents(now.amountCents)}`,
    date: () => `the date to ${formatPeriodDate(now.date)}`,
    payeeName: () => now.payeeName ? `the payee to ${now.payeeName}` : "the payee to none",
    categoryId: () => `the category to ${(now.categoryId && category(now.categoryId)) || "Uncategorised"}`,
    accountId: () => `the account to ${account(now.accountId) || "another one"}`,
    notes: () => "the notes",
    tags: () => "the tags",
    cleared: () => `this to ${now.cleared ? "cleared" : "pending"}`,
  };
  return new Intl.ListFormat("en").format(fields.map((field) => text[field]()));
}
