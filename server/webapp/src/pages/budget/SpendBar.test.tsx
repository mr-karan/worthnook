/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import type { BudgetCategoryPlan } from "@/api/budget";
import { SpendBar } from "./SpendBar";

afterEach(cleanup);

function category(spend: BudgetCategoryPlan["spend"]): BudgetCategoryPlan {
  return {
    categoryId: "food", categoryName: "Food", assignedCents: 0, activityCents: 0, availableCents: 0, spendingCents: 0,
    monthLeftCents: 0, upcomingCents: 0, isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0,
    target: null, targetProgress: null, status: "funded", spend,
  };
}

function bar(spend: BudgetCategoryPlan["spend"]) {
  const { container } = render(<SpendBar category={category(spend)} />);
  return container.querySelector<HTMLElement>('[data-slot="spend-bar"]');
}

test("under fills green to the server's percent", () => {
  const element = bar({ budgetCents: 10_000_00, percent: 60, state: "under" });
  expect(element?.dataset.state).toBe("under");
  const fill = element?.firstElementChild as HTMLElement;
  expect(fill.className).toContain("bg-positive");
  expect(fill.style.width).toBe("60%");
});

test("met fills the track in blue", () => {
  const fill = bar({ budgetCents: 35_280_00, percent: 100, state: "met" })?.firstElementChild as HTMLElement;
  expect(fill.className).toContain("bg-met");
  expect(fill.style.width).toBe("100%");
});

test("over fills the track in red and ticks where the budget ended", () => {
  const element = bar({ budgetCents: 5_000_00, percent: 125, state: "over" });
  const [fill, tick] = Array.from(element?.children ?? []) as HTMLElement[];
  expect(fill?.className).toContain("bg-destructive");
  expect(fill?.style.width).toBe("100%");
  expect(tick?.style.left).toBe("80%");
});

test("no budget and no spending draws nothing", () => {
  expect(bar({ budgetCents: 0, percent: null, state: "none" })).toBeNull();
});
