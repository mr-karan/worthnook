import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type {
  CategoriesResponse,
  Category,
  CategoryGroup,
  CategoryGroupsResponse,
} from "@/lib/types";

import { qk } from "./keys";
import { invalidateLedger } from "./invalidateLedger";

export function useCategories(enabled = true) {
  return useQuery({
    queryKey: qk.categories,
    enabled,
    queryFn: () => api.get<CategoriesResponse>("/api/v1/categories"),
    select: (d) => d.categories,
  });
}

export function useCategoryGroups(enabled = true) {
  return useQuery({
    queryKey: qk.categoryGroups,
    enabled,
    queryFn: () => api.get<CategoryGroupsResponse>("/api/v1/category-groups"),
    select: (d) => d.groups,
  });
}

export interface CreateCategoryGroupVars {
  name: string;
  isIncome: boolean;
  sortOrder: number;
}

/**
 * Create a category group (POST /api/v1/category-groups). The server assigns
 * the id and returns the created row, so callers can immediately hang
 * categories off it. Groups are the plan's top level, so the budget tree is
 * invalidated alongside the group/category lists.
 */
export function useCreateCategoryGroup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: CreateCategoryGroupVars) =>
      api.post<{ group: CategoryGroup }>("/api/v1/category-groups", vars),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: qk.categoryGroups });
      void client.invalidateQueries({ queryKey: qk.categories });
      invalidateLedger(client);
    },
  });
}

export interface CreateCategoryVars {
  name: string;
  groupId: string;
  sortOrder: number;
}

/** Create a category (POST /api/v1/categories) inside an existing group. */
export function useCreateCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: CreateCategoryVars) =>
      api.post<{ category: Category }>("/api/v1/categories", vars),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: qk.categories });
      void client.invalidateQueries({ queryKey: qk.categoryGroups });
      invalidateLedger(client);
    },
  });
}
