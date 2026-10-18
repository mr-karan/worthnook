import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";

import { api } from "@/lib/api";
import { invalidateLedger } from "@/api/invalidateLedger";
import { SuggestedCategory, useInlineCategorySuggestion } from "@/components/CategorySuggestions";
import { CategoryPicker } from "@/components/CategoryPicker";
import { Button } from "@/components/ui/button";
import { useUndo } from "@/undo/UndoProvider";

import type { CatGroup } from "./filters";

/** Leave cached read models intact while the server decides the category;
 * refetch every affected window after success or failure. */
function useSetCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; categoryId: string | null }) =>
      api.patch(`/api/v1/transactions/${vars.id}`, { categoryId: vars.categoryId }),
    onError: () => toast.add({ title: "Could not update category. Try again.", type: "error" }),
    onSettled: () => invalidateLedger(client),
  });
}

export function CategoryCell({
  transactionId,
  categoryId,
  categoryName,
  groups,
}: {
  transactionId: string;
  categoryId: string | null;
  categoryName: string | null;
  groups: CatGroup[];
}) {
  const { suggestion, onSuggestionApplied } = useInlineCategorySuggestion(transactionId);
  const setCategory = useSetCategory();
  const { trackTxnCategory } = useUndo();

  function choose(nextId: string | null) {
    if (nextId === categoryId) return;
    setCategory.mutate(
      { id: transactionId, categoryId: nextId },
      {
        onSuccess: () => {
          onSuggestionApplied?.();
          trackTxnCategory({
            transactionId,
            previousCategoryId: categoryId,
            label: "Category updated",
          });
        },
      },
    );
  }

  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1">
    <CategoryPicker value={categoryId} groups={groups} onChange={choose} disabled={setCategory.isPending}
      label={categoryName ?? "Uncategorised"}
      trigger={<Button type="button" variant="ghost" size="xs"
        className="h-auto max-w-full justify-start truncate rounded-md border-0 p-0 font-normal text-muted-foreground"
        data-empty={!categoryName || undefined} />} />
    {!categoryId ? <SuggestedCategory suggestion={suggestion}
      categoryName={(id) => groups.flatMap((group) => group.categories).find((category) => category.id === id)?.name ?? null}
      onApply={choose} busy={setCategory.isPending} /> : null}
    </span>
  );
}
