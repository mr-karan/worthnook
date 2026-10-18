import { sql, type SQLWrapper } from "drizzle-orm";
import { addDays, addMonths, dayDiff } from "./time.ts";

export function monthContaining(date: string, startDay: number): string {
  return addDays(date, 1 - startDay).slice(0, 7);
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

export function monthKeySql(date: SQLWrapper, startDay: number) {
  return sql<string>`substr(date(${date}, ${1 - startDay} || ' days'), 1, 7)`;
}
