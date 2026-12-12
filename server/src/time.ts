/** Dates follow the household's civil day, not the server's: a 02:00 IST snapshot must not file under yesterday in UTC. */
export function nowMs(): number {
  return Date.now();
}

export function todayInTimezone(timezone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

const MS_PER_DAY = 86_400_000;

export function formatYmdParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Format a UTC civil date without toISOString's expanded years. */
export function formatYmdUtc(date: Date): string {
  return formatYmdParts(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function utcCalendarDate(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  return date;
}

/** A strict YYYY-MM month with a positive year and a real month number. */
export function isValidYm(value: unknown): value is string {
  return typeof value === "string" && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** A budget needs room for 24 months of history and the following month's end. */
export function isBudgetMonth(value: unknown): value is string {
  return isValidYm(value) && value >= "0003-01" && value <= "9999-10";
}

/** A strict YYYY-MM-DD date that actually exists in the UTC calendar. */
export function isValidYmd(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = utcCalendarDate(year!, month! - 1, day!);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day;
}

function epochDay(ymd: string): number {
  return Date.parse(`${ymd}T00:00:00Z`) / MS_PER_DAY;
}

/** Signed whole days from b to a, independent of local time and DST. */
export function dayDiff(a: string, b: string): number {
  return epochDay(a) - epochDay(b);
}

export function addDays(ymd: string, days: number): string {
  return formatYmdUtc(new Date((epochDay(ymd) + days) * MS_PER_DAY));
}

export function lastDayOfMonth(month: string): string {
  const [year, number] = month.split("-").map(Number);
  const date = utcCalendarDate(year!, number!, 0);
  return formatYmdUtc(date);
}

export function addMonths(month: string, delta: number): string {
  const [year, number] = month.split("-").map(Number);
  const date = utcCalendarDate(year!, number! - 1 + delta, 1);
  return formatYmdUtc(date).slice(0, 7);
}

/** Whole calendar months from one YYYY-MM month to another, signed. */
export function monthsBetween(from: string, to: string): number {
  const [fromYear, fromNumber] = from.split("-").map(Number);
  const [toYear, toNumber] = to.split("-").map(Number);
  return (toYear! * 12 + toNumber!) - (fromYear! * 12 + fromNumber!);
}

export const EARLIEST_TRANSACTION_DATE = "1900-01-01";

/** Days past today a transaction may be dated: a year of scheduled rows, plus one day for timezones ahead of UTC. */
const TRANSACTION_FUTURE_DAYS = 367;

/** The latest date a transaction may carry, at least a year after today in every household timezone. */
export function latestTransactionDate(now = new Date(nowMs())): string {
  return addDays(formatYmdUtc(now), TRANSACTION_FUTURE_DAYS);
}
