import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { AssignmentChange, BudgetPlan } from "./budget";
import { invalidateLedger } from "./invalidateLedger";

/** Server-derived; an unfunded goal is `behind`, never overspent. */
export type GoalStatus = "reached" | "on_track" | "behind" | "overdue";

export interface Goal {
  categoryId: string;
  categoryName: string;
  groupName: string;
  goalCents: number;
  /** The envelope's Available; negative when the goal was spent from. */
  savedCents: number;
  remainingCents: number;
  dueDate: string;
  assignedCents: number;
  neededCents: number;
  toGoCents: number;
  status: GoalStatus;
}

export interface SweepMove {
  categoryId: string;
  categoryName: string;
  amountCents: number;
}

export interface SweepPreview {
  month: string;
  toCategoryId: string;
  moves: SweepMove[];
  totalCents: number;
}

/** Under ["budget"], so every ledger write refreshes it. */
export const goalsKey = ["budget", "goals"] as const;

export function useGoals(month: string, enabled = true) {
  return useQuery({
    queryKey: [...goalsKey, month] as const,
    enabled,
    queryFn: () => api.get<{ month: string; goals: Goal[] }>(`/api/v1/budget/goals?month=${encodeURIComponent(month)}`),
  });
}

export function useSweepPreview(month: string, toCategoryId: string, enabled = true) {
  return useQuery({
    queryKey: [...goalsKey, month, "sweep", toCategoryId] as const,
    enabled: enabled && toCategoryId !== "",
    queryFn: () => api.get<SweepPreview>(
      `/api/v1/budget/sweep?month=${encodeURIComponent(month)}&toCategoryId=${encodeURIComponent(toCategoryId)}`,
    ),
  });
}

export function useSweep() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { month: string; toCategoryId: string; categoryIds: string[] }) =>
      api.post<BudgetPlan & { moves: SweepMove[]; changes: AssignmentChange[] }>("/api/v1/budget/sweep", vars),
    onSuccess: () => invalidateLedger(client),
  });
}
