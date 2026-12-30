// Display only: nothing here classifies a row or adds money up.

import { useAuthStatus } from "@/api/auth";
import { dateIn, dateLocale, fullDate } from "@/lib/dates";
import { formatRegisterDate } from "./filters";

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

export function useHouseholdTimeZone(): string | null {
  return useAuthStatus().data?.timezone ?? null;
}

const timeFormats = new Map<string, Intl.DateTimeFormat>();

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
  return new Intl.DateTimeFormat(dateLocale(), {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone,
  }).format(epochMs);
}

/** The household's date at a moment, such as when a balance was checked. */
export const momentDate = (epochMs: number, timeZone: string | null) =>
  fullDate(dateIn(timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, new Date(epochMs)));

export function uncategorizedNote(count: number): string {
  return `${count} ${count === 1 ? "needs" : "need"} a category`;
}
