import type { BudgetGroupPlan } from "@/api/budget";

/** Keep card-payment reservations where their non-spending label is visible. */
export function orderPlanGroups(groups: BudgetGroupPlan[]): BudgetGroupPlan[] {
  return [...groups].sort((a, b) => {
    const aCards = a.categories.some((category) => category.isCreditCardPayment);
    const bCards = b.categories.some((category) => category.isCreditCardPayment);
    return Number(bCards) - Number(aCards);
  });
}
