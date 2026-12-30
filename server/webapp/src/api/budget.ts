import { type QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { AutoAssignStrategy, Bootstrap, BudgetPlan, CategoryTarget } from "@/lib/types";

import type { ApplyInput } from "./planning";
import { bootstrapKey, budgetKey, invalidateLedger } from "./ledger";

export type { AutoAssignStrategy, BudgetCategoryPlan, BudgetGroupPlan, BudgetPlan, CategoryStatus, CategoryTarget, TargetBehavior, TargetProgress } from "@/lib/types";

export const budgetPlanQuery = (month: string) =>
  queryOptions({
    queryKey: budgetKey(month),
    queryFn: ({ signal }) => api.get<BudgetPlan>(`/api/v1/budget/plan?month=${encodeURIComponent(month)}`, signal),
  });

export const useBudgetPlan = (month: string | null) => useQuery({ ...budgetPlanQuery(month ?? ""), enabled: month !== null });

function refreshPlan(client: QueryClient, month: string, plan: BudgetPlan) {
  const launch = client.getQueryData<Bootstrap>(bootstrapKey);
  if (launch?.month === month) client.setQueryData(bootstrapKey, { ...launch, budget: plan });
  else client.setQueryData(budgetKey(month), plan);
  void invalidateLedger(client);
}

function usePlanWrite<V extends { month: string }>(write: (vars: V) => Promise<BudgetPlan>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (plan, vars) => refreshPlan(client, vars.month, plan),
  });
}

export function useAssignBudget() {
  return usePlanWrite((vars: { categoryId: string; month: string; assignedCents: number; expectedAssignedCents?: number }) =>
    api.post<BudgetPlan>("/api/v1/budget/assign", vars));
}

export function useSetTarget() {
  return usePlanWrite((vars: { month: string; categoryId: string; target: CategoryTarget }) =>
    api.put<BudgetPlan>(`/api/v1/budget/targets/${encodeURIComponent(vars.categoryId)}`, { month: vars.month, target: vars.target }));
}

export function useClearTarget() {
  return usePlanWrite(({ categoryId, ...months }: { month: string; categoryId: string; startMonth?: string; endMonth?: string }) =>
    api.del<BudgetPlan>(`/api/v1/budget/targets/${encodeURIComponent(categoryId)}?${new URLSearchParams(months)}`));
}

/** `categoryId: null` previews the whole month. */
export function useAutoAssignPreview(month: string, categoryId: string | null, enabled = true) {
  return useQuery({
    queryKey: [...budgetKey(month), "auto-assign", categoryId] as const,
    enabled,
    queryFn: ({ signal }) => api.get<{ strategies: { strategy: AutoAssignStrategy; deltaCents: number; addedCents: number; removedCents: number; changedCount?: number; changes?: AssignmentChange[] }[] }>(
      `/api/v1/budget/auto-assign?month=${encodeURIComponent(month)}${categoryId === null ? "" : `&categoryId=${encodeURIComponent(categoryId)}`}`,
      signal,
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
      api.post<BudgetPlan & { changes: AssignmentChange[]; undo?: ApplyInput }>("/api/v1/budget/auto-assign", vars),
    onSuccess: ({ changes: _changes, undo: _undo, ...plan }, vars) => refreshPlan(client, vars.month, plan),
  });
}
