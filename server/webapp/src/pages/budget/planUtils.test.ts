import { expect, test } from "vitest";

import type { BudgetCategoryPlan, BudgetGroupPlan } from "@/api/budget";
import { orderPlanGroups } from "./planUtils";

const category = (overrides: Partial<BudgetCategoryPlan>): BudgetCategoryPlan => ({
  categoryId: "food",
  categoryName: "Food",
  assignedCents: 0,
  activityCents: 0,
  availableCents: 0,
  spendingCents: 0,
  monthLeftCents: 0,
  upcomingCents: 0,
  isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty", spend: { budgetCents: 0, percent: null, state: "none" },
  ...overrides,
});

test("credit-card payment groups appear before ordinary category groups", () => {
  const ordinary: BudgetGroupPlan = {
    groupId: "ordinary",
    groupName: "Living",
    categories: [category({})],
    totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 },
  };
  const cards: BudgetGroupPlan = {
    groupId: "cards",
    groupName: "Credit card payments",
    totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 },
    categories: [category({ categoryId: "card", isCreditCardPayment: true, cashOverspentCents: 0, creditOverspentCents: 0, target: null, targetProgress: null, status: "empty", spend: { budgetCents: 0, percent: null, state: "none" } })],
  };

  expect(orderPlanGroups([ordinary, cards]).map((group) => group.groupId)).toEqual(["cards", "ordinary"]);
});
