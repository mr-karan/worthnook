import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { invalidateLedger } from "./invalidateLedger";

// GET /plan and POST /assign return the same BudgetPlan, so an assign refreshes the whole month atomically.

export type TargetBehavior = "set_aside" | "refill";

export type CategoryTarget =
  | { kind: "monthly"; behavior: TargetBehavior; amountCents: number; dueDay: number | null }
  | { kind: "weekly"; behavior: TargetBehavior; amountCents: number; weekday: number }
  | { kind: "by_date"; amountCents: number; dueDate: string; repeatMonths: number | null };

export interface TargetProgress {
  neededCents: number;
  toGoCents: number;
  dueDate: string | null;
  expired: boolean;
}

/** The server's word for an envelope's state; the client never derives it.
 *  `overspent_card` is overspending that is only card debt: a warning, because
 *  it does not come out of Ready to Assign. */
export type CategoryStatus = "overspent" | "overspent_card" | "underfunded" | "funded" | "empty";

export interface BudgetCategoryPlan {
  categoryId: string;
  categoryName: string;
  assignedCents: number;
  activityCents: number;
  availableCents: number;
  // Net spending charged to the envelope this month; zero for a card payment
  // envelope, whose activity is a derived move rather than spending.
  spendingCents: number;
  // Planned minus spending for this month alone; availableCents is the rolling balance.
  monthLeftCents: number;
  upcomingCents: number;
  // A credit-card account's companion payment envelope.
  isCreditCardPayment: boolean;
  /** Overspending paid in cash: it leaves Ready to Assign next month. */
  cashOverspentCents: number;
  /** Overspending on a card: it stays as card debt. */
  creditOverspentCents: number;
  target: CategoryTarget | null;
  targetProgress: TargetProgress | null;
  status: CategoryStatus;
}
export interface BudgetTotals {
  assignedCents: number;
  activityCents: number;
  spendingCents: number;
  monthLeftCents: number;
  availableCents: number;
}


export interface BudgetGroupPlan {
  groupId: string;
  groupName: string;
  categories: BudgetCategoryPlan[];
  totals: BudgetTotals;
}

export interface BudgetPlan {
  month: string;
  /** The month as dates, and how many of its days have passed on the
   *  household's today (all of a past month, none of a future one). */
  period: { startDate: string; endDate: string; elapsedDays: number; totalDays: number };
  readyToAssign: number;
  /** The server's terms: cashCents - availableCents - creditOverspentCents = readyToAssign. */
  readyToAssignParts: { cashCents: number; availableCents: number; creditOverspentCents: number };
  groups: BudgetGroupPlan[];
  totals: BudgetTotals;
  /** What every target asks of this month ("Cost to Be Me"). */
  targetsNeededCents: number;
  underfundedCents: number;
}

const budgetKey = (month: string) => ["budget", month] as const;
export function useBudgetPlan(month: string, enabled = true) {
  return useQuery({
    queryKey: budgetKey(month),
    enabled,
    queryFn: () =>
      api.get<BudgetPlan>(`/api/v1/budget/plan?month=${encodeURIComponent(month)}`),
  });
}

/** Assign an envelope. The POST returns the refreshed plan, written straight
 * into the cache; every other ledger read refreshes. */
export function useAssignBudget() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { categoryId: string; month: string; assignedCents: number }) =>
      api.post<BudgetPlan>("/api/v1/budget/assign", vars),
    onSuccess: (plan, vars) => {
      client.setQueryData(budgetKey(vars.month), plan);
      invalidateLedger(client, { except: budgetKey(vars.month) });
    },
  });
}

/** Move money between two envelopes for a month. `fromCategoryId === null`
    pulls the amount from Ready-to-Assign (only the destination is written).
    The cached plan keeps the server's last figures until the response lands;
    nothing is projected locally, because a projection cannot keep the group
    and plan totals in step with the rows. */
export interface MoveBudgetVars {
  month: string;
  fromCategoryId: string | null;
  toCategoryId: string;
  amountCents: number;
}

export function useMoveBudget() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: MoveBudgetVars) =>
      api.post<BudgetPlan>("/api/v1/budget/move", vars),
    onSuccess: (plan, vars) => {
      client.setQueryData(budgetKey(vars.month), plan);
      invalidateLedger(client, { except: budgetKey(vars.month) });
    },
  });
}


/** A target write returns the month's plan. Only the plan and its Auto-Assign
 *  preview depend on targets, so nothing else in the ledger refreshes. */
function targetWritten(client: QueryClient) {
  return (plan: BudgetPlan, vars: { month: string }) => {
    client.setQueryData(budgetKey(vars.month), plan);
    void client.invalidateQueries({ queryKey: [...budgetKey(vars.month), "auto-assign"] });
  };
}

export function useSetTarget() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { month: string; categoryId: string; target: CategoryTarget }) =>
      api.put<BudgetPlan>(`/api/v1/budget/targets/${encodeURIComponent(vars.categoryId)}`, { month: vars.month, target: vars.target }),
    onSuccess: targetWritten(client),
  });
}

export function useClearTarget() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { month: string; categoryId: string }) =>
      api.del<BudgetPlan>(`/api/v1/budget/targets/${encodeURIComponent(vars.categoryId)}?month=${encodeURIComponent(vars.month)}`),
    onSuccess: targetWritten(client),
  });
}


export type AutoAssignStrategy =
  | "underfunded"
  | "assigned_last_month"
  | "spent_last_month"
  | "average_assigned"
  | "average_spent"
  | "reset_available"
  | "reset_assigned";

export interface AutoAssignPreview {
  strategies: { strategy: AutoAssignStrategy; deltaCents: number }[];
}

/** What each strategy would change, for the whole month or one category. The
 *  plan's own key prefix means any plan write refreshes it. */
export function useAutoAssignPreview(month: string, categoryId: string | null, enabled = true) {
  return useQuery({
    queryKey: [...budgetKey(month), "auto-assign", categoryId] as const,
    enabled,
    queryFn: () => api.get<AutoAssignPreview>(
      `/api/v1/budget/auto-assign?month=${encodeURIComponent(month)}${categoryId === null ? "" : `&categoryId=${encodeURIComponent(categoryId)}`}`,
    ),
  });
}

export interface AssignmentChange {
  categoryId: string;
  previousAssignedCents: number;
  assignedCents: number;
}

export function useAutoAssign() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { month: string; strategy: AutoAssignStrategy; categoryIds?: string[] }) =>
      api.post<BudgetPlan & { changes: AssignmentChange[] }>("/api/v1/budget/auto-assign", vars),
    onSuccess: ({ changes: _changes, ...plan }, vars) => {
      client.setQueryData(budgetKey(vars.month), plan);
      invalidateLedger(client, { except: budgetKey(vars.month) });
    },
  });
}
