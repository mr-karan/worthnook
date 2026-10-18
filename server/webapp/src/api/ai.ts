import { useMutation } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { RuleInput } from "@/lib/rulesTypes";

export interface CategorySuggestion {
  transactionId: string;
  categoryId: string | null;
  source: "rule" | "learned" | "dictionary" | "history" | "model" | "none";
  confidence: number;
  confidenceLevel: "high" | "medium" | "low";
  reason: string;
}

export function useCategorySuggestions() {
  return useMutation({
    mutationFn: (transactionIds: string[]) =>
      api.post<{ suggestions: CategorySuggestion[] }>("/api/v1/ai/category-suggestions", { transactionIds }),
  });
}

export interface RuleProposal {
  title: string;
  reason: string;
  evidence: { matches: number; share: number; examples: string[] };
  rule: RuleInput;
}

export function useRuleProposals() {
  return useMutation({
    mutationFn: () => api.post<{ proposals: RuleProposal[] }>("/api/v1/ai/rule-proposals", {}),
  });
}

export interface QuickEntryDraft {
  amountCents: number;
  isIncome: boolean;
  payeeName: string | null;
  /** The account words the line used, whether or not they matched one account. */
  accountHint: string | null;
  accountId: string | null;
  categoryId: string | null;
  notes: string | null;
  date: string | null;
  confidenceLevel: "high" | "medium" | "low";
}

export function useParseQuickEntry() {
  return useMutation({
    mutationFn: (input: { text: string; today: string; minorDigits: number; accounts: { id: string; name: string }[]; categories: { id: string; name: string }[]; payees: { name: string; categoryId?: string | null }[] }) =>
      api.post<QuickEntryDraft>("/api/v1/ai/quick-entry/parse", input),
  });
}
