// Today is the household's calendar date in its timezone, never this machine's clock.

import { apiRequest } from "./api.ts";
import type { CliConfig } from "./config.ts";
import { UsageError } from "./flags.ts";

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const YM = /^(\d{4})-(\d{2})$/;

export function todayYmd(timezone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function ensureMonth(value: string, flag: string): string {
  const match = YM.exec(value);
  const month = match ? Number(match[2]) : 0;
  if (!match || month < 1 || month > 12) {
    throw new UsageError(`--${flag} must be a real YYYY-MM month, got "${value}".`);
  }
  return value;
}

/** The first and last YYYY-MM-DD of a household month, as the server resolves it. */
export async function monthRange(config: CliConfig, month: string, flag = "month"): Promise<{ start: string; end: string }> {
  ensureMonth(month, flag);
  const resolved = await apiRequest<{ startDate: string; endDate: string }>(config, "/month", { query: { month } });
  return { start: resolved.startDate, end: resolved.endDate };
}

export function ensureYmd(value: string, flag: string): string {
  const match = YMD.exec(value);
  if (!match) {
    throw new UsageError(`--${flag} must be a YYYY-MM-DD date, got "${value}".`);
  }
  const [, y, m, d] = match.map(Number);
  if (!m || !d || m < 1 || m > 12 || d < 1 || d > daysIn(y ?? 0, m)) {
    throw new UsageError(`--${flag} is not a real calendar date: "${value}".`);
  }
  return value;
}

/** YYYY-MM-DD sorts as text, so plain string comparison orders dates. */
export function ensureRange(from: string | undefined, to: string | undefined): void {
  if (from !== undefined && to !== undefined && from > to) {
    throw new UsageError(`--from ${from} is after --to ${to}.`);
  }
}
