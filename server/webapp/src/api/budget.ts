import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { AutoAssignStrategy, Bootstrap, BudgetPlan, CategoryTarget } from "@/lib/types";

import { bootstrapKey, budgetKey, invalidateLedger } from "./ledger";

export type { AutoAssignStrategy, BudgetCategoryPlan, BudgetGroupPlan, BudgetPlan, CategoryStatus, CategoryTarget, TargetBehavior, TargetProgress } from "@/lib/types";

export function useBudgetPlan(month: string | null) {
  return useQuery({
    queryKey: budgetKey(month ?? ""),
    enabled: month !== null,
    queryFn: () => api.get<BudgetPlan>(`/api/v1/budget/plan?month=${encodeURIComponent(month ?? "")}`),
  });
}

function refreshPlan(client: QueryClient, month: string, plan: BudgetPlan) {
  const launch = client.getQueryData<Bootstrap>(bootstrapKey);
  if (launch?.month === month) client.setQueryData(bootstrapKey, { ...launch, budget: plan });
  else client.setQueryData(budgetKey(month), plan);
  return invalidateLedger(client);
}

function usePlanWrite<V extends { month: string }>(write: (vars: V) => Promise<BudgetPlan>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (plan, vars) => refreshPlan(client, vars.month, plan),
  });
}

export function useAssignBudget() {
  return usePlanWrite((vars: { categoryId: string; month: string; assignedCents: number }) =>
    api.post<BudgetPlan>("/api/v1/budget/assign", vars));
}

/** `fromCategoryId: null` draws from Ready to Assign. */
export interface MoveBudgetVars {
  month: string;
  fromCategoryId: string | null;
  toCategoryId: string;
  amountCents: number;
}

export function useMoveBudget() {
  return usePlanWrite((vars: MoveBudgetVars) => api.post<BudgetPlan>("/api/v1/budget/move", vars));
}

export function useSetTarget() {
  return usePlanWrite((vars: { month: string; categoryId: string; target: CategoryTarget }) =>
    api.put<BudgetPlan>(`/api/v1/budget/targets/${encodeURIComponent(vars.categoryId)}`, { month: vars.month, target: vars.target }));
}

export function useClearTarget() {
  return usePlanWrite((vars: { month: string; categoryId: string }) =>
    api.del<BudgetPlan>(`/api/v1/budget/targets/${encodeURIComponent(vars.categoryId)}?month=${encodeURIComponent(vars.month)}`));
}

/** `categoryId: null` previews the whole month. */
export function useAutoAssignPreview(month: string, categoryId: string | null, enabled = true) {
  return useQuery({
    queryKey: [...budgetKey(month), "auto-assign", categoryId] as const,
    enabled,
    queryFn: () => api.get<{ strategies: { strategy: AutoAssignStrategy; deltaCents: number }[] }>(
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
    onSuccess: ({ changes: _changes, ...plan }, vars) => refreshPlan(client, vars.month, plan),
  });
}
