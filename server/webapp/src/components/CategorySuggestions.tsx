import { createContext, useContext, useState } from "react";

import { useCategorySuggestions, type CategorySuggestion } from "@/api/ai";
import { useBulkSetCategory } from "@/api/transactions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";

const SOURCE_LABELS: Record<CategorySuggestion["source"], string> = {
  rule: "Rule", learned: "Learned rule", dictionary: "Merchant dictionary",
  history: "Payee history", model: "Model", none: "No suggestion",
};

export const CategorySuggestionContext = createContext<{
  suggestions: CategorySuggestion[];
  remove: (transactionId: string) => void;
} | null>(null);

export function useInlineCategorySuggestion(transactionId: string) {
  const context = useContext(CategorySuggestionContext);
  return {
    suggestion: context?.suggestions.find((item) => item.transactionId === transactionId),
    onSuggestionApplied: context ? () => context.remove(transactionId) : undefined,
  };
}
export function SuggestedCategory({ suggestion, categoryName, onApply, busy }: {
  suggestion: CategorySuggestion | undefined;
  categoryName: (id: string) => string | null;
  onApply: (categoryId: string) => void;
  busy?: boolean;
}) {
  if (!suggestion?.categoryId) return null;
  const name = categoryName(suggestion.categoryId);
  if (!name) return null;
  const detail = suggestion.source === "model"
    ? `${suggestion.confidenceLevel} confidence. ${suggestion.reason}` : undefined;
  return (
    <Button type="button" variant="outline" size="sm" disabled={busy} title={detail}
      aria-label={`Apply ${name} suggestion from ${SOURCE_LABELS[suggestion.source]}`}
      onClick={() => onApply(suggestion.categoryId!)} className="h-auto min-h-7 max-w-full whitespace-normal text-left">
      {name} · {SOURCE_LABELS[suggestion.source]}{detail ? ` · ${suggestion.confidenceLevel} confidence` : ""}
    </Button>
  );
}

/** Explicitly request only the currently rendered uncategorised rows; never mutate on detection. */
export function CategorySuggestionBatch({ ids, onSuggestions, suggestions, categoryName }: {
  ids: string[];
  onSuggestions: (suggestions: CategorySuggestion[]) => void;
  suggestions: CategorySuggestion[];
  categoryName: (id: string) => string | null;
}) {
  const request = useCategorySuggestions();
  const bulk = useBulkSetCategory();
  const [bulkError, setBulkError] = useState("");
  const eligible = suggestions.filter((s) => ids.includes(s.transactionId) && s.categoryId && categoryName(s.categoryId) && s.confidenceLevel === "high");
  async function applyAll() {
    setBulkError("");
    const groups = new Map<string, string[]>();
    for (const suggestion of eligible) {
      const id = suggestion.categoryId!;
      groups.set(id, [...(groups.get(id) ?? []), suggestion.transactionId]);
    }
    try {
      for (const [categoryId, groupIds] of groups) await bulk.mutateAsync({ ids: groupIds, categoryId });
      onSuggestions(suggestions.filter((s) => !eligible.includes(s)));
      toast.add({ title: `Categorised ${eligible.length} ${eligible.length === 1 ? "transaction" : "transactions"}`, type: "success" });
    } catch (error) {
      setBulkError(error instanceof Error ? error.message : "Could not set all categories. Try again.");
    }
  }
  if (ids.length === 0) return null;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline" disabled={request.isPending || bulk.isPending}
        onClick={() => request.mutate(ids.slice(0, 50), { onSuccess: (data) => onSuggestions(data.suggestions) })}>
        {request.isPending ? "Finding categories…" : "Suggest categories"}
      </Button>
      {eligible.length > 0 ? <Button type="button" size="sm" variant="outline" disabled={request.isPending || bulk.isPending}
        onClick={() => void applyAll()}>Apply all high-confidence ({eligible.length})</Button> : null}
      {request.isError ? <Badge variant="destructive" role="alert">{request.error.message}</Badge> : null}
      {bulkError ? <Badge variant="destructive" role="alert">{bulkError}</Badge> : null}
    </span>
  );
}
