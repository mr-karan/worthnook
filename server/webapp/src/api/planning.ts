import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { AssignmentChange, BudgetPlan } from "./budget";
import { LEDGER } from "./ledger";

import type { ApplyInput, CompareInput, Comparison, PlanPreview, PreviewInput } from "../../../src/planning";
export type { ApplyInput, CompareInput, Comparison, PlanChange, PlanPreview, PreviewInput, Scenario } from "../../../src/planning";

export type ReviewInput = PreviewInput | CompareInput;

export function previewPlan(input: ReviewInput) {
  return "options" in input
    ? api.post<Comparison>("/api/v1/budget/compare", input)
    : api.post<PlanPreview>("/api/v1/budget/preview", input);
}

export function applyPlan({ month, scenario, revision }: ApplyInput) {
  return api.post<BudgetPlan & { changes: AssignmentChange[]; undo: ApplyInput }>(
    "/api/v1/budget/apply", { month, scenario, revision },
  );
}

export function isReviewLink(hash: string) {
  return hash.startsWith("#review=") || hash.startsWith("#compare=");
}

/** Links carry only a request. The server validates every field and recalculates the preview. */
export function parseReview(hash: string): ReviewInput | null {
  if (!isReviewLink(hash) || hash.length > 1024 * 1024) return null;
  try {
    const data = JSON.parse(decodeURIComponent(hash.slice(hash.indexOf("=") + 1)));
    if (typeof data?.month !== "string" || !/^\d{4}-\d{2}$/.test(data.month)) return null;
    if (hash.startsWith("#compare=")) {
      if (!Array.isArray(data.options) || data.options.length < 2 || data.options.length > 3) return null;
      return { month: data.month, options: data.options };
    }
    if (!["payday", "assign", "purchase", "cover"].includes(data.scenario?.kind)) return null;
    return { month: data.month, scenario: data.scenario };
  } catch {
    return null;
  }
}

export function usePlanPreview(input: ReviewInput | null) {
  return useQuery<PlanPreview | Comparison>({
    queryKey: [LEDGER, "preview", input],
    queryFn: () => {
      if (!input) throw new Error("Choose a plan to preview.");
      return previewPlan(input);
    },
    enabled: input !== null,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useApplyPlan({ closePreview = false } = {}) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: applyPlan,
    // Undo still refreshes an open review. Applying from the dialog closes it.
    onSuccess: () => client.invalidateQueries({
      queryKey: [LEDGER],
      predicate: query => !closePreview || query.queryKey[1] !== "preview",
    }),
  });
}
