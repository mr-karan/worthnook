import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Category, CategoryGroup } from "@/lib/types";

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
    mutationFn: (id: string) => api.del<{ deleted: true }>(`/api/v1/category-groups/${id}`),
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
      api.patch<{ category: Category }>(`/api/v1/categories/${id}`, patch),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useDeleteCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ deleted: true }>(`/api/v1/categories/${id}`),
    onSuccess: () => invalidateLedger(client),
  });
}
