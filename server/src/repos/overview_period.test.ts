import { expect, test } from "vitest";
import { overviewPeriod } from "./overview_period.ts";
import { addDays } from "../time.ts";

test("cycle-to-date compares equal elapsed days and navigates whole periods", () => {
  const period = overviewPeriod("2026-09-05", "2026-09-05", "month", 26);
  expect(period).toMatchObject({ startDate: "2026-08-26", endDate: "2026-09-05", cycleEnd: "2026-09-25",
    kind: "month", previousAsOf: "2026-08-25", nextAsOf: null, isCurrent: true });
  expect(period.comparison).toEqual({ days: 11, shortened: false,
    current: { startDate: "2026-08-26", endDate: "2026-09-05" },
    previous: { startDate: "2026-07-26", endDate: "2026-08-05" } });
  expect(overviewPeriod(period.previousAsOf, "2026-09-05", "month", 26).nextAsOf).toBe("2026-09-05");
});

test("month ends compare the same number of days, not 31 against 28", () => {
  const period = overviewPeriod("2026-03-31", "2026-09-05", "month", 1);
  expect(period.cycleEnd).toBe("2026-03-31");
  expect(period.comparison).toEqual({ days: 28, shortened: true,
    current: { startDate: "2026-03-01", endDate: "2026-03-28" },
    previous: { startDate: "2026-02-01", endDate: "2026-02-28" } });
  expect(period.endDate).toBe("2026-03-31");
  expect(period.nextAsOf).toBe("2026-04-30");
});

test("leap years and salary cycles crossing February retain equal windows", () => {
  expect(overviewPeriod("2024-03-31", "2026-09-05", "month", 1).comparison.days).toBe(29);
  const period = overviewPeriod("2026-03-25", "2026-09-05", "month", 26);
  expect(period.comparison.days).toBe(28);
  expect(period.comparison.previous).toEqual({ startDate: "2026-01-26", endDate: "2026-02-22" });
  expect(period.comparison.current).toEqual({ startDate: "2026-02-26", endDate: "2026-03-25" });
});

test("year boundaries, the first day, and a historical as-of within this cycle", () => {
  const january = overviewPeriod("2026-01-01", "2026-09-05", "month", 1);
  expect(january.previousAsOf).toBe("2025-12-31");
  expect(january.comparison.days).toBe(1);
  expect(january.comparison.previous).toEqual({ startDate: "2025-12-01", endDate: "2025-12-01" });
  const historical = overviewPeriod("2026-09-01", "2026-09-05", "month", 26);
  expect(historical.isCurrent).toBe(false);
  expect(historical.nextAsOf).toBeNull();
});

test("ISO years below 100 are not remapped to the twentieth century", () => {
  const period = overviewPeriod("0099-01-05", "2026-09-05", "month", 26);
  expect(period.startDate).toBe("0098-12-26");
  expect(period.comparison.days).toBe(11);
  expect(period.nextAsOf).toBe("0099-02-25");
});

test.each([
  ["2026-02-01", 1, "2026-02-01", "2026-02-28"],
  ["2024-02-01", 1, "2024-02-01", "2024-02-29"],
  ["2026-04-01", 1, "2026-04-01", "2026-04-30"],
  ["2026-03-01", 1, "2026-03-01", "2026-03-31"],
  ["2026-09-25", 26, "2026-08-26", "2026-09-25"],
  ["2026-09-26", 26, "2026-09-26", "2026-10-25"],
  ["2026-02-27", 28, "2026-01-28", "2026-02-27"],
  ["2026-02-28", 28, "2026-02-28", "2026-03-27"],
  ["2026-01-01", 26, "2025-12-26", "2026-01-25"],
])("configured month on %s starting on %s has adjacent full ranges", (today, day, start, end) => {
  const period = overviewPeriod(today, today, "month", day);
  expect(period).toMatchObject({ startDate: start, cycleEnd: end, endDate: today });
  const previous = overviewPeriod(period.previousAsOf, today, "month", day);
  expect(addDays(previous.cycleEnd, 1)).toBe(period.startDate);
  const next = overviewPeriod(addDays(period.cycleEnd, 1), today, "month", day);
  expect(next.startDate).toBe(addDays(end, 1));
});

test("legacy mode names select the same saved household month", () => {
  const cycle = overviewPeriod("2026-09-05", "2026-09-05", "month", 26);
  const month = overviewPeriod("2026-09-05", "2026-09-05", "month", 26);
  expect(month).toEqual({ ...cycle, kind: "month" });
  expect(month.month).toBe("2026-08");
});
