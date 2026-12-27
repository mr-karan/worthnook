// The API's YYYY-MM-DD is a local date, so format from local Date parts, never toISOString (UTC).

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function iso(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The calendar date now in a timezone. */
export const dateIn = (timeZone: string, now = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(now);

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

const monthAndYear = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" });
const civilDate = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** "4 Oct" for a YYYY-MM-DD date. Formatted in UTC so the civil date never shifts with the browser's zone. */
export function shortDate(date: string): string {
  return civilDate.format(new Date(`${date}T00:00:00Z`));
}

export function monthTitle(now = new Date()): string {
  return monthAndYear.format(now);
}

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonthKey(value: string | null | undefined): value is string {
  return typeof value === "string" && MONTH_PATTERN.test(value);
}

export function shiftMonth(month: string, delta: number): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const shifted = new Date(year!, monthNumber! - 1 + delta, 1);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}`;
}

/** "27 Dec 2026, 2:02 pm" in the reader's own zone and style. */
export const momentText = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The same, with only the time for a moment today. */
export const recentText = (ms: number) =>
  iso(new Date(ms)) === iso(new Date()) ? new Date(ms).toLocaleTimeString(undefined, { timeStyle: "short" }) : momentText(ms);
