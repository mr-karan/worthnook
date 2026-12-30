import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Category, CategoryGroup } from "@/lib/types";

import type { ChangedRow } from "./changes";
import { invalidateLedger } from "./ledger";

export function useCreateCategoryGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { name: string; isIncome?: boolean; isInvesting?: boolean; sortOrder?: number }) =>
      api.post<{ group: CategoryGroup }>("/api/v1/category-groups", vars),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useUpdateCategoryGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string; name?: string; isIncome?: boolean; isInvesting?: boolean; sortOrder?: number }) =>
      api.patch<{ group: CategoryGroup }>(`/api/v1/category-groups/${id}`, patch),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useDeleteCategoryGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ deleted: true; changeId: number | null }>(`/api/v1/category-groups/${id}`),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useCreateCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { name: string; groupId: string; sortOrder?: number }) =>
      api.post<{ category: Category }>("/api/v1/categories", vars),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useUpdateCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: { id: string; name?: string; groupId?: string; hidden?: boolean; sortOrder?: number }) =>
      api.patch<{ category: Category; changeId: number | null }>(`/api/v1/categories/${id}`, patch),
    onSuccess: () => invalidateLedger(client),
  });
}

/** Puts a category or a group before another of its kind, or last. */
export function useMoveInPlan() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, id, beforeId }: { kind: "category" | "group"; id: string; beforeId: string | null }) =>
      api.post<{ changeId: number | null }>(`/api/v1/${kind === "group" ? "category-groups" : "categories"}/${id}/move`, { beforeId }),
    // Also after a refusal: the order moved since it was read.
    onSettled: () => invalidateLedger(client),
  });
}

export interface DeletionEffect {
  before: { readyToAssign: number };
  after: { readyToAssign: number };
  rowCounts: Record<string, number>;
  rows: ChangedRow[];
}

/** What deleting a category would do, tried on the server and not saved. */
export function usePreviewDeleteCategory() {
  return useMutation({
    mutationFn: ({ id, month }: { id: string; month: string }) =>
      api.post<DeletionEffect>("/api/v1/changes/preview", { month, steps: [{ tool: "delete_category", args: { id } }] }),
  });
}

export function useDeleteCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ deleted: true; changeId: number | null }>(`/api/v1/categories/${id}`),
    onSuccess: () => invalidateLedger(client),
  });
}
