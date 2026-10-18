import type { BudgetCategoryPlan, BudgetPlan } from "@/api/budget";

export type BurnDownStatus = "over-budget" | "over-pace" | "on-pace";

export interface BurnDownRow {
  categoryId: string;
  name: string;
  spendingCents: number;
  assignedCents: number;
  /** Spent over planned, above 1 past the plan. A net refund draws nothing. */
  barShare: number;
  status: BurnDownStatus;
}

export const BURN_DOWN_STATUS_LABEL: Record<BurnDownStatus, string> = {
  "over-budget": "Over budget",
  "over-pace": "Ahead of pace",
  "on-pace": "On pace",
};

export function elapsedShare(period: BudgetPlan["period"]): number {
  return period.totalDays > 0 ? period.elapsedDays / period.totalDays : 0;
}

/** Card payment envelopes are left out: the server reports no spending for them. */
export function burnDownRows(categories: BudgetCategoryPlan[], period: BudgetPlan["period"]): BurnDownRow[] {
  const elapsed = elapsedShare(period);
  return categories
    .filter((category) => !category.isCreditCardPayment && category.assignedCents > 0)
    .map((category) => {
      const spentShare = category.spendingCents / category.assignedCents;
      const status: BurnDownStatus = category.spendingCents > category.assignedCents ? "over-budget"
        : spentShare > elapsed ? "over-pace" : "on-pace";
      return {
        categoryId: category.categoryId,
        name: category.categoryName,
        spendingCents: category.spendingCents,
        assignedCents: category.assignedCents,
        barShare: Math.max(0, spentShare),
        status,
      };
    });
}
