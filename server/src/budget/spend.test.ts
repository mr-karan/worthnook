import { expect, test } from "vitest";

import { spendProgress } from "./spend.ts";

test("money left is under, with the share spent", () => {
  expect(spendProgress(6_000_00, 4_000_00, false)).toEqual({ budgetCents: 10_000_00, percent: 60, state: "under" });
});

test("spending exactly what there was is met", () => {
  expect(spendProgress(35_280_00, 0, false)).toEqual({ budgetCents: 35_280_00, percent: 100, state: "met" });
});

test("a negative Available is over, and the percent passes 100", () => {
  expect(spendProgress(6_240_00, -1_240_00, false)).toEqual({ budgetCents: 5_000_00, percent: 125, state: "over" });
});

test("spending with no budget at all is over with no percent", () => {
  expect(spendProgress(500_00, -500_00, false)).toEqual({ budgetCents: 0, percent: null, state: "over" });
});

test("a funded category with nothing spent is under at zero", () => {
  expect(spendProgress(0, 2_000_00, false)).toEqual({ budgetCents: 2_000_00, percent: 0, state: "under" });
});

test("rollover counts toward what the category had", () => {
  // 1,000 carried in, 1,000 assigned, 1,500 spent: 500 left of 2,000.
  expect(spendProgress(1_500_00, 500_00, false)).toEqual({ budgetCents: 2_000_00, percent: 75, state: "under" });
});

test("nothing budgeted and nothing spent has no state", () => {
  expect(spendProgress(0, 0, false)).toEqual({ budgetCents: 0, percent: null, state: "none" });
});

test("a net refund never reads as negative spending", () => {
  expect(spendProgress(-200_00, 1_200_00, false)).toEqual({ budgetCents: 1_000_00, percent: 0, state: "under" });
});

test("a card payment envelope has no spending bar", () => {
  expect(spendProgress(0, 3_000_00, true)).toEqual({ budgetCents: 3_000_00, percent: null, state: "none" });
});
