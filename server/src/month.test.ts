import { expect, test } from "vitest";
import { householdMonth, monthContaining, monthWindow } from "./month.ts";

test.each([
  ["2026-09-25", 26, "2026-08", "2026-08-26", "2026-09-25"],
  ["2026-09-26", 26, "2026-09", "2026-09-26", "2026-10-25"],
  ["2026-01-01", 28, "2025-12", "2025-12-28", "2026-01-27"],
  ["2024-02-29", 1, "2024-02", "2024-02-01", "2024-02-29"],
  ["2026-02-28", 28, "2026-02", "2026-02-28", "2026-03-27"],
])("%s belongs to the anchor-start key %s", (date, day, key, start, end) => {
  expect(monthContaining(date, day)).toBe(key);
  expect(monthWindow(key, day)).toEqual({ month: key, startDate: start, endDate: end });
});

test("full month progress clamps past and future keys and preserves partial current figures", () => {
  expect(householdMonth("2026-09-05", 26)).toEqual({
    month: "2026-08", currentMonth: "2026-08", startDay: 26, today: "2026-09-05",
    startDate: "2026-08-26", endDate: "2026-09-25", previousMonth: "2026-07", nextMonth: "2026-09",
    elapsedDays: 11, totalDays: 31,
  });
  expect(householdMonth("2026-09-05", 26, "2026-07").elapsedDays).toBe(31);
  expect(householdMonth("2026-09-05", 26, "2026-09").elapsedDays).toBe(0);
});
