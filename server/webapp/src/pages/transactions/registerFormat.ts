// Display only: nothing here classifies a row or adds money up.

import { useUsers } from "@/api/users";
import { formatRegisterDate } from "./filters";

/** "Wed, 24 Sept", with the year only outside the current one. Today and
 *  yesterday keep their relative word ahead of the date. */
export function dayHeading(date: string, today: string | null = null): string {
  const [year, month, day] = date.split("-").map(Number);
  const label = formatRegisterDate(date, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: today?.startsWith(`${year}-`) ? undefined : "numeric",
  });
  if (!today) return label;
  const diffDays = Math.round((Date.parse(today) - Date.UTC(year, month - 1, day)) / 86_400_000);
  if (diffDays === 0) return `Today · ${label}`;
  if (diffDays === 1) return `Yesterday · ${label}`;
  return label;
}

/** The household timezone, or null until the users response has arrived. */
export function useHouseholdTimeZone(): string | null {
  return useUsers().timezone;
}

const timeFormats = new Map<string, Intl.DateTimeFormat>();

/** "10:42" for an occurrence instant, read on the household clock. */
export function formatTimeOfDay(epochMs: number, timeZone: string): string {
  let format = timeFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", timeZone });
    timeFormats.set(timeZone, format);
  }
  return format.format(epochMs);
}

/** Cut, never recomputed, so every digit of the formatter's output survives. */
export function splitMinorDigits(formatted: string, minorDigits: number): { whole: string; fraction: string } {
  const point = formatted.lastIndexOf(".");
  if (minorDigits === 0 || point < 0 || !new RegExp(`^\\d{${minorDigits}}$`).test(formatted.slice(point + 1))) {
    return { whole: formatted, fraction: "" };
  }
  return { whole: formatted.slice(0, point), fraction: formatted.slice(point) };
}

export function timestampLabel(epochMs: number, timeZone: string | null): string {
  if (!timeZone) return "Loading household time…";
  return new Intl.DateTimeFormat("en-GB", {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone,
  }).format(epochMs);
}

/** "1 needs a category", "3 need a category". */
export function uncategorizedNote(count: number): string {
  return `${count} ${count === 1 ? "needs" : "need"} a category`;
}
