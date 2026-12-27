import { iso, parseIsoDate } from "@/lib/dates";
import { formatRegisterDate } from "@/pages/transactions/filters";

export function formatPeriodDate(date: string): string {
  return formatRegisterDate(date, { day: "numeric", month: "short", year: "numeric" });
}

export function formatPeriodRange(startDate: string, endDate: string): string {
  const start = startDate.slice(0, 4) === endDate.slice(0, 4)
    ? formatRegisterDate(startDate, { day: "numeric", month: "short" })
    : formatPeriodDate(startDate);
  return `${start} – ${formatPeriodDate(endDate)}`;
}

/** The month up to `asOf`, as the server will answer it, so Previous works before the answer arrives. */
export function loadingPeriod(asOf: string | undefined, salaryDay: number | undefined) {
  const date = parseIsoDate(asOf ?? "");
  if (!asOf || !date || !salaryDay) return undefined;
  const monthIndex = date.getMonth() - (date.getDate() < salaryDay ? 1 : 0);
  const day = (offset: number) => iso(new Date(date.getFullYear(), monthIndex, salaryDay + offset));
  return { startDate: day(0), endDate: asOf, previousAsOf: day(-1), nextAsOf: null, isCurrent: false };
}
