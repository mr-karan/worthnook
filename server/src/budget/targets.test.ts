import { describe, expect, test } from "vitest";

import { categoryStatus, hasStarted, targetFromRow, targetProgress, targetToRow, type CategoryTarget } from "./targets.ts";

// The household's October runs 26 Oct to 25 Nov.
const october = { month: "2026-10", startDay: 26, startDate: "2026-10-26", endDate: "2026-11-25" };
const calendarOctober = { month: "2026-10", startDay: 1, startDate: "2026-10-01", endDate: "2026-10-31" };

function figures(carryover: number, assigned = 0, activity = 0) {
  return { assignedCents: assigned, activityCents: activity, availableCents: carryover + assigned + activity };
}

describe("monthly targets", () => {
  test("set aside asks for the full amount whatever the balance holds", () => {
    const t: CategoryTarget = { kind: "monthly", behavior: "set_aside", amountCents: 25_000_00, dueDay: null };
    expect(targetProgress(t, october, figures(40_000_00, 10_000_00))).toMatchObject({ neededCents: 25_000_00, toGoCents: 15_000_00 });
  });

  test("refill asks only for the gap to the amount", () => {
    const t: CategoryTarget = { kind: "monthly", behavior: "refill", amountCents: 6_000_00, dueDay: 1 };
    expect(targetProgress(t, october, figures(2_500_00)).neededCents).toBe(3_500_00);
    expect(targetProgress(t, october, figures(9_000_00)).neededCents).toBe(0);
  });

  test("refill makes good an overspent carryover", () => {
    const t: CategoryTarget = { kind: "monthly", behavior: "refill", amountCents: 6_000_00, dueDay: null };
    expect(targetProgress(t, october, figures(-1_000_00)).neededCents).toBe(7_000_00);
  });

  test("spending this month does not change what the month needs", () => {
    const t: CategoryTarget = { kind: "monthly", behavior: "refill", amountCents: 6_000_00, dueDay: null };
    expect(targetProgress(t, october, figures(1_000_00, 5_000_00, -4_000_00))).toMatchObject({ neededCents: 5_000_00, toGoCents: 0 });
  });
});

test("a start month survives storage and leaves earlier months out", () => {
  for (const target of [
    { kind: "monthly", behavior: "refill", amountCents: 1, dueDay: null },
    { kind: "weekly", behavior: "refill", amountCents: 1, weekday: 0 },
    { kind: "by_date", amountCents: 1, dueDate: "2027-08-31", repeatMonths: 12 },
  ] satisfies CategoryTarget[]) {
    expect(targetFromRow(targetToRow(target))).toEqual(target);
    expect(hasStarted(target, "2020-01")).toBe(true);
    const later: CategoryTarget = { ...target, startMonth: "2027-01" };
    expect(targetFromRow(targetToRow(later))).toEqual(later);
    expect(["2026-12", "2027-01", "2027-02"].map(month => hasStarted(later, month))).toEqual([false, true, true]);
  }
});

describe("weekly targets", () => {
  test("multiplies by the weekday's occurrences in the household month", () => {
    const thursday: CategoryTarget = { kind: "weekly", behavior: "set_aside", amountCents: 500_00, weekday: 4 };
    const monday: CategoryTarget = { kind: "weekly", behavior: "set_aside", amountCents: 500_00, weekday: 1 };
    expect(targetProgress(thursday, calendarOctober, figures(0)).neededCents).toBe(2_500_00);
    expect(targetProgress(monday, calendarOctober, figures(0)).neededCents).toBe(2_000_00);
    // 31 October is the fifth Saturday.
    expect(targetProgress({ ...thursday, weekday: 6 }, calendarOctober, figures(0)).neededCents).toBe(2_500_00);
  });
});

describe("by-date targets", () => {
  test("spread what is missing over the months left, rounding up", () => {
    const t: CategoryTarget = { kind: "by_date", amountCents: 1_00_000_00, dueDate: "2027-01-31", repeatMonths: null };
    // The 31st falls in the cycle that starts 26 Jan.
    const p = targetProgress(t, october, figures(10_000_00));
    expect(p).toMatchObject({ neededCents: 22_500_00, dueDate: "2027-01-31", expired: false });
  });

  test("rounds a remainder up to the next minor unit", () => {
    const t: CategoryTarget = { kind: "by_date", amountCents: 100, dueDate: "2026-12-31", repeatMonths: null };
    expect(targetProgress(t, calendarOctober, figures(0)).neededCents).toBe(34);
  });

  test("a repeating target rolls its due date forward", () => {
    const insurance: CategoryTarget = { kind: "by_date", amountCents: 24_000_00, dueDate: "2026-03-15", repeatMonths: 12 };
    const p = targetProgress(insurance, calendarOctober, figures(0));
    expect(p.dueDate).toBe("2027-03-15");
    expect(p.neededCents).toBe(4_000_00);
  });

  test("a repeat clamps the day to a short month", () => {
    const t: CategoryTarget = { kind: "by_date", amountCents: 1_000_00, dueDate: "2026-08-31", repeatMonths: 1 };
    expect(targetProgress(t, { month: "2027-02", startDay: 1, startDate: "2027-02-01", endDate: "2027-02-28" }, figures(0)).dueDate)
      .toBe("2027-02-28");
  });

  test("a non-repeating target past its date asks for nothing", () => {
    const t: CategoryTarget = { kind: "by_date", amountCents: 50_000_00, dueDate: "2026-06-30", repeatMonths: null };
    expect(targetProgress(t, calendarOctober, figures(0))).toMatchObject({ neededCents: 0, toGoCents: 0, expired: true });
  });

  test("a met balance needs nothing", () => {
    const t: CategoryTarget = { kind: "by_date", amountCents: 50_000_00, dueDate: "2027-06-30", repeatMonths: null };
    expect(targetProgress(t, calendarOctober, figures(60_000_00)).neededCents).toBe(0);
  });
});

describe("status", () => {
  const progress = (toGo: number) => ({ neededCents: toGo, toGoCents: toGo, dueDate: null, expired: false });
  const none = { cashOverspentCents: 0, creditOverspentCents: 0 };
  test("overspent outranks a target", () => {
    expect(categoryStatus(-1, { cashOverspentCents: 1, creditOverspentCents: 0 }, progress(5))).toBe("overspent");
  });
  test("overspending that is only card debt is overspent_card", () => {
    expect(categoryStatus(-5, { cashOverspentCents: 0, creditOverspentCents: 5 }, null)).toBe("overspent_card");
  });
  test("mixed cash and card overspending is overspent", () => {
    expect(categoryStatus(-5, { cashOverspentCents: 2, creditOverspentCents: 3 }, null)).toBe("overspent");
  });
  test("a target with money to go is underfunded even with a balance", () => {
    expect(categoryStatus(100, none, progress(5))).toBe("underfunded");
  });
  test("a met target is funded at zero balance", () => {
    expect(categoryStatus(0, none, progress(0))).toBe("funded");
  });
  test("no target and no money is empty", () => {
    expect(categoryStatus(0, none, null)).toBe("empty");
    expect(categoryStatus(1, none, null)).toBe("funded");
  });
});

test("every target shape round-trips through its stored row", () => {
  const shapes: CategoryTarget[] = [
    { kind: "monthly", behavior: "refill", amountCents: 1, dueDay: null },
    { kind: "weekly", behavior: "set_aside", amountCents: 2, weekday: 0 },
    { kind: "by_date", amountCents: 3, dueDate: "2027-01-01", repeatMonths: 12 },
  ];
  for (const shape of shapes) expect(targetFromRow(targetToRow(shape))).toEqual(shape);
});

test("repeating goals recover the original day after a short month, even across salary periods", () => {
  const target = { kind: "by_date", amountCents: 500, dueDate: "2026-01-31", repeatMonths: 1 } as const;
  expect(targetProgress(target, october, figures(0)).dueDate).toBe("2026-10-31");
  expect(targetProgress({ ...target, dueDate: "2026-01-05" }, october, figures(0)).dueDate).toBe("2026-11-05");
});
