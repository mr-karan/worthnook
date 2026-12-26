import { sql, type SQLWrapper } from "drizzle-orm";
import { addDays, addMonths, dayDiff } from "./time.ts";

export function monthContaining(date: string, startDay: number): string {
  const month = date.slice(0, 7);
  return Number(date.slice(8)) >= startDay ? month : addMonths(month, -1);
}

export function monthWindow(month: string, startDay: number) {
  const day = String(startDay).padStart(2, "0");
  return { month, startDate: `${month}-${day}`, endDate: addDays(`${addMonths(month, 1)}-${day}`, -1) };
}

export function householdMonth(today: string, startDay: number, selected?: string) {
  const currentMonth = monthContaining(today, startDay);
  const window = monthWindow(selected ?? currentMonth, startDay);
  const totalDays = dayDiff(window.endDate, window.startDate) + 1;
  return { ...window, startDay, today, currentMonth,
    previousMonth: addMonths(window.month, -1), nextMonth: addMonths(window.month, 1),
    elapsedDays: Math.max(0, Math.min(totalDays, dayDiff(today, window.startDate) + 1)), totalDays,
  };
}

export type HouseholdMonth = ReturnType<typeof householdMonth>;

// Same key as monthContaining without date() on every row: a day before startDay belongs to the previous month.
export function monthKeySql(date: SQLWrapper, startDay: number) {
  if (startDay === 1) return sql<string>`substr(${date}, 1, 7)`;
  return sql<string>`CASE WHEN substr(${date}, 9, 2) >= ${String(startDay).padStart(2, "0")} THEN substr(${date}, 1, 7)
    ELSE substr(date(substr(${date}, 1, 8) || '01', '-1 month'), 1, 7) END`;
}
