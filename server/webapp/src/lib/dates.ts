import { currencyCode } from "./money";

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

/**
 * Dates follow the household's currency: the month first for US dollars, the day first for every other. The browser's
 * language would show two people in one household different dates, and often nobody chose it.
 */
const monthFirst = () => currencyCode() === "USD";
export const dateLocale = () => monthFirst() ? "en-US" : "en-GB";

const formats = new Map<string, Intl.DateTimeFormat>();

/** A YYYY-MM-DD date in words. Formatted in UTC so the civil date never shifts with the browser's zone. */
export function civilDate(date: string, options: Intl.DateTimeFormatOptions): string {
  const key = dateLocale() + JSON.stringify(options);
  let format = formats.get(key);
  if (!format) formats.set(key, format = new Intl.DateTimeFormat(dateLocale(), { ...options, timeZone: "UTC" }));
  return format.format(new Date(`${date}T00:00:00Z`));
}

/** "4 Oct 2026", or "Oct 4, 2026" in US dollars. */
export const fullDate = (date: string) => civilDate(date, { day: "numeric", month: "short", year: "numeric" });

/** "4 Oct", with the year when it is not this one. */
export const shortDate = (date: string, today = iso(new Date())) =>
  date.slice(0, 4) === today.slice(0, 4) ? civilDate(date, { day: "numeric", month: "short" }) : fullDate(date);

export function monthTitle(now = new Date()): string {
  return now.toLocaleDateString(dateLocale(), { month: "long", year: "numeric" });
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** A typed date as YYYY-MM-DD, or why it is not one. 5/1/27 is read in the household's order, so show the answer in words. */
export function readDate(raw: string, today = new Date()): { date: string } | { error: string } {
  const text = raw.trim().toLowerCase();
  const day = { today: 0, yesterday: -1, tomorrow: 1 }[text];
  if (day !== undefined) return { date: iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + day)) };
  const unreadable = { error: `Enter a date like ${fullDate(iso(today))}, or pick one from the calendar.` };
  const parts = text.replace(/(\d)(st|nd|rd|th)\b/, "$1").split(/[\s,./-]+/).filter(Boolean);
  if (parts.length !== 3) return unreadable;
  const named = parts.findIndex((part) => /^[a-z]{3,}$/.test(part));
  if (named === 2) return unreadable;
  const yearFirst = /^\d{4}$/.test(parts[0]!);
  let [y, m, d] = yearFirst ? parts : [parts[2]!, parts[1]!, parts[0]!];
  if (named >= 0) {
    if (yearFirst && named !== 1) return unreadable;
    const name = parts[named]!;
    m = String(MONTHS.findIndex((month) => month.startsWith(name === "sept" ? "sep" : name)) + 1);
    if (!yearFirst) d = parts[1 - named]!;
  } else if (!yearFirst && (Number(m) > 12 || (monthFirst() && Number(d) <= 12))) [m, d] = [d, m];
  if (!/^(\d{4}|\d{2})$/.test(y!) || !/^\d{1,2}$/.test(m!) || !/^\d{1,2}$/.test(d!) || m === "0") return unreadable;
  const date = `${y!.length === 2 ? "20" + y : y}-${pad(Number(m))}-${pad(Number(d))}`;
  if (date < "1900") return { error: "Choose a date from 1900 onward." };
  return isIsoDate(date) ? { date } : { error: "This date does not exist." };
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

const timeText = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { timeStyle: "short" });

/** "27 Dec 2026, 2:02 pm" in the reader's own zone and clock. */
export const momentText = (ms: number) => `${fullDate(iso(new Date(ms)))}, ${timeText(ms)}`;

/** The same, with only the time for a moment today. */
export const recentText = (ms: number) => iso(new Date(ms)) === iso(new Date()) ? timeText(ms) : momentText(ms);
