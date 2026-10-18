import type { RecurringFlag } from "@/api/reports_recurring";
import { shortDate } from "@/lib/dates";
import { fmtCents } from "@/lib/money";

const MS_PER_DAY = 86_400_000;

function utc(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

/** Whole days from `from` to `to`, both YYYY-MM-DD. */
export function dayOffset(from: string, to: string): number {
  return Math.round((utc(to) - utc(from)) / MS_PER_DAY);
}

export function dateAfter(from: string, days: number): string {
  return new Date(utc(from) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** "Oct" for a YYYY-MM month. */
export function shortMonth(month: string): string {
  return new Date(utc(`${month}-01`)).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" });
}

/** A flag is a question for a person, never an edit. */
export function recurringFlagText(flag: RecurringFlag): string {
  const payee = flag.payeeName ?? "an unnamed schedule";
  if (flag.kind === "price_change") {
    return `${payee} went from ${fmtCents(flag.expectedCents)} to ${fmtCents(flag.latestCents)} on ${shortDate(flag.latestDate)}.`;
  }
  return flag.lastSeenDate === null
    ? `No charge from ${payee} on record. Cancelled?`
    : `No charge from ${payee} since ${shortDate(flag.lastSeenDate)}. Cancelled?`;
}
