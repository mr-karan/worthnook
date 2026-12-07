import { addDays, addMonths, dayDiff } from "../time.ts";
import { monthContaining, monthWindow } from "../month.ts";

export type OverviewPeriodKind = "month";

export function overviewPeriod(asOf: string, today: string, kind: OverviewPeriodKind, salaryDay: number) {
  const month = monthContaining(asOf, salaryDay);
  const { startDate: cycleStart, endDate: cycleEnd } = monthWindow(month, salaryDay);
  const previousAsOf = addDays(cycleStart, -1);
  const previousStart = monthWindow(addMonths(month, -1), salaryDay).startDate;
  const elapsedDays = dayDiff(asOf, cycleStart) + 1;
  const previousDays = dayDiff(cycleStart, previousStart);
  const days = Math.min(elapsedDays, previousDays);
  const followingEnd = monthWindow(addMonths(month, 1), salaryDay).endDate;
  return {
    kind, month, startDate: cycleStart, endDate: asOf, cycleEnd, salaryDay, today,
    isCurrent: asOf === today,
    previousAsOf,
    nextAsOf: cycleEnd >= today ? null : followingEnd < today ? followingEnd : today,
    comparison: {
      days,
      shortened: days < elapsedDays,
      current: { startDate: cycleStart, endDate: addDays(cycleStart, days - 1) },
      previous: { startDate: previousStart, endDate: addDays(previousStart, days - 1) },
    },
  };
}

export type OverviewPeriod = ReturnType<typeof overviewPeriod>;
