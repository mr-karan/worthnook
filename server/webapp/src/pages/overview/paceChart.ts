import type { PaceDay } from "@/api/reports_pace";
import { currencyMinorDigits, fmtCents } from "@/lib/money";

export function hasPaceData(days: PaceDay[]): boolean {
  return days.some((day) => [day.currentCents, day.previousCents, day.medianCents]
    .some((value) => value !== null && value !== 0));
}

/** Chart geometry only. Every plotted amount stays the server's figure. */
export function paceAxis(days: PaceDay[]) {
  const scale = 10 ** currencyMinorDigits();
  const values = days.flatMap((day) => [day.currentCents, day.previousCents, day.medianCents])
    .filter((value): value is number => value !== null);
  const max = Math.max(scale, ...values);
  const min = Math.min(0, ...values);
  const target = (max * 1.08 - min) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  const step = Math.max(scale, ([1, 2, 2.5, 5, 10].find((factor) => factor * magnitude >= target) ?? 10) * magnitude);
  const top = Math.ceil(max * 1.08 / step) * step;
  const bottom = Math.floor(min / step) * step;
  const ticks = Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, index) => bottom + index * step);
  return {
    domain: [bottom, top], ticks,
    format: (value: number) => fmtCents(value, { wholeUnits: true }),
  };
}

export function paceDayTicks(lastDay: number): number[] {
  return [1, 5, 10, 15, 20, 25, lastDay].filter((day, index, all) => day <= lastDay && all.indexOf(day) === index);
}

export function paceDate(date: string): string {
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`)).replace(/,/g, "");
}
