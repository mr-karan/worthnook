import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type {
  ImportRulesResult,
  RuleInput,
  RecategoriseResult,
  RulesExport,
  RulesResponse,
} from "@/lib/rulesTypes";
import { invalidateLedger, invalidateRules } from "./invalidateLedger";
import { qk } from "./keys";

export function useRules(enabled = true) {
  return useQuery({
    queryKey: qk.rules,
    enabled,
    retry: false,
    queryFn: () => api.get<RulesResponse>("/api/v1/rules"),
  });
}

export function useCreateRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: RuleInput) => api.post("/api/v1/rules", input),
    onSuccess: () => invalidateRules(client),
  });
}

export function useUpdateRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; input: Partial<RuleInput> }) =>
      api.patch(`/api/v1/rules/${vars.id}`, vars.input),
    onSuccess: () => invalidateRules(client),
  });
}

export function useDeleteRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del(`/api/v1/rules/${id}`),
    onSuccess: () => invalidateRules(client),
  });
}

// Correct-and-relearn: one PATCH sets the category and, with relearn, repoints
// the payee's learned rule in the same server command.
export function useRecategorise() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; categoryId: string; relearn?: boolean }) =>
      api.patch<RecategoriseResult>(`/api/v1/transactions/${encodeURIComponent(vars.id)}`, {
        categoryId: vars.categoryId,
        relearn: vars.relearn,
      }),
    onSuccess: () => {
      invalidateLedger(client);
      invalidateRules(client);
    },
  });
}

// Learned rules are excluded by default. Returns the parsed export.
export function exportRules(includeLearned = false) {
  const suffix = includeLearned ? "?includeLearned=true" : "";
  return api.get<RulesExport>(`/api/v1/rules/export${suffix}`);
}

export function useImportRules() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (payload: RulesExport) =>
      api.post<ImportRulesResult>("/api/v1/rules/import", payload),
    onSuccess: () => invalidateRules(client),
  });
}
