/** How a category's spending stands against what it had this month, so no client decides it. */
export type SpendState = "none" | "under" | "met" | "over";

export interface SpendProgress {
  /** What the category had to spend this month: spending plus Available, so rollover and refunds count. */
  budgetCents: number;
  /** Spending as a whole percent of budgetCents; above 100 when overspent. Null with no budget. */
  percent: number | null;
  state: SpendState;
}

/**
 * over: Available is below zero. met: spending used exactly what there was. under: money is left.
 * none: a card payment envelope, or a category with no budget and no spending.
 */
export function spendProgress(spendingCents: number, availableCents: number, isCreditCardPayment: boolean): SpendProgress {
  const budgetCents = spendingCents + availableCents;
  if (isCreditCardPayment || (budgetCents <= 0 && spendingCents <= 0 && availableCents >= 0)) {
    return { budgetCents: Math.max(0, budgetCents), percent: null, state: "none" };
  }
  const state: SpendState = availableCents < 0 ? "over" : availableCents === 0 && spendingCents > 0 ? "met" : "under";
  const percent = budgetCents > 0 ? Math.round((Math.max(0, spendingCents) * 100) / budgetCents) : null;
  return { budgetCents: Math.max(0, budgetCents), percent, state };
}
