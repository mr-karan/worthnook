import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { goalsKey } from "./goals";
import { invalidateLedger } from "./invalidateLedger";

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

/** Server-derived; `overspent_card` is card debt only, so it does not come out of Ready to Assign. */
export type CategoryStatus = "overspent" | "overspent_card" | "underfunded" | "funded" | "empty";

export interface BudgetCategoryPlan {
  categoryId: string;
  categoryName: string;
  assignedCents: number;
  activityCents: number;
  availableCents: number;
  // Zero for a card payment envelope, whose activity is a derived move, not spending.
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
  /** The spending bar, decided by the server: what the category had this month and how much of it went. */
  spend: { budgetCents: number; percent: number | null; state: "none" | "under" | "met" | "over" };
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
  /** `elapsedDays` counts to household today: all of a past month, none of a future one. */
  period: { startDate: string; endDate: string; elapsedDays: number; totalDays: number };
  readyToAssign: number;
  /** The server's terms: cashCents - availableCents - creditOverspentCents - laterAssignedCents = readyToAssign. */
  readyToAssignParts: { cashCents: number; availableCents: number; creditOverspentCents: number; laterAssignedCents: number };
  groups: BudgetGroupPlan[];
  totals: BudgetTotals;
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

/** `fromCategoryId: null` draws from Ready to Assign; the plan is never projected locally, only replaced by the response. */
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


function targetWritten(client: QueryClient) {
  return (plan: BudgetPlan, vars: { month: string }) => {
    client.setQueryData(budgetKey(vars.month), plan);
    void client.invalidateQueries({ queryKey: [...budgetKey(vars.month), "auto-assign"] });
    void client.invalidateQueries({ queryKey: goalsKey });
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

/** `categoryId: null` previews the whole month. */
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
