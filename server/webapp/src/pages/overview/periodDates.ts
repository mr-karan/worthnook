import { formatRegisterDate } from "@/pages/transactions/filters";

/** Such as "26 Sept 2026". */
export function formatPeriodDate(date: string): string {
  return formatRegisterDate(date, { day: "numeric", month: "short", year: "numeric" });
}

export function formatPeriodRange(startDate: string, endDate: string): string {
  const start = startDate.slice(0, 4) === endDate.slice(0, 4)
    ? formatRegisterDate(startDate, { day: "numeric", month: "short" })
    : formatPeriodDate(startDate);
  return `${start} – ${formatPeriodDate(endDate)}`;
}
