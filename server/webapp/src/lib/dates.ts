// Local-date helpers. The API uses "YYYY-MM-DD" text in the user's local sense,
// so we format from local Date parts (never toISOString, which is UTC).

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function iso(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Parse a local calendar date without UTC conversion or Date.parse's rollover. */
export function parseIsoDate(value: string): Date | null {
  if (!ISO_DATE_PATTERN.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

export function isIsoDate(value: string): boolean {
  return parseIsoDate(value) !== null;
}

export interface DateRange {
  startDate: string;
  endDate: string;
}

/** "4 Oct" for a YYYY-MM-DD date. Formatted in UTC so the civil date never shifts with the browser's zone. */
export function shortDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** Readable local calendar date, without a year ("5 Oct"). */
export function formatShortDate(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

/** "January 2026" style label for a first-of-month range. */
export function monthTitle(now = new Date()): string {
  return now.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A "YYYY-MM" month key with a real month number. */
export function isMonthKey(value: string | null | undefined): value is string {
  return typeof value === "string" && MONTH_PATTERN.test(value);
}

export function shiftMonth(month: string, delta: number): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const shifted = new Date(year!, monthNumber! - 1 + delta, 1);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}`;
}
