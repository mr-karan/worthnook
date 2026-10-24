import { expect, test } from "vitest";

import type { BudgetCategoryPlan } from "@/api/budget";
import { burnDownRows, elapsedShare } from "./burnDown";

const HALF = { startDate: "2026-06-01", endDate: "2026-06-30", elapsedDays: 15, totalDays: 30 };

const category = (overrides: Partial<BudgetCategoryPlan>): BudgetCategoryPlan => ({
  categoryId: "food", categoryName: "Food", assignedCents: 100_00, activityCents: 0, availableCents: 0,
  spendingCents: 0, monthLeftCents: 100_00, upcomingCents: 0, isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty", spend: { budgetCents: 0, percent: null, state: "none" }, ...overrides,
});

test("status compares the server's spending with the plan and the elapsed month", () => {
  const rows = burnDownRows([
    category({ categoryId: "calm", spendingCents: 50_00 }),
    category({ categoryId: "fast", spendingCents: 50_01 }),
    category({ categoryId: "over", spendingCents: 120_00 }),
    category({ categoryId: "exact", spendingCents: 100_00 }),
  ], HALF);
  expect(rows.map((row) => [row.categoryId, row.status, row.barShare])).toEqual([
    ["calm", "on-pace", 0.5],
    ["fast", "over-pace", 0.5001],
    ["over", "over-budget", 1.2],
    ["exact", "over-pace", 1],
  ]);
});

test("only planned spending envelopes are drawn, and a net refund draws no bar", () => {
  const rows = burnDownRows([
    category({ categoryId: "unplanned", assignedCents: 0, spendingCents: 40_00 }),
    category({ categoryId: "card", isCreditCardPayment: true, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty", spend: { budgetCents: 0, percent: null, state: "none" }, assignedCents: 500_00 }),
    category({ categoryId: "refunded", spendingCents: -30_00 }),
  ], HALF);
  expect(rows.map((row) => [row.categoryId, row.status, row.barShare])).toEqual([["refunded", "on-pace", 0]]);
});

test("a future month has none of its days gone and a past month all of them", () => {
  expect(elapsedShare({ ...HALF, elapsedDays: 0 })).toBe(0);
  expect(elapsedShare({ ...HALF, elapsedDays: 30 })).toBe(1);
  const [row] = burnDownRows([category({ spendingCents: 1_00 })], { ...HALF, elapsedDays: 0 });
  expect(row?.status).toBe("over-pace");
});
