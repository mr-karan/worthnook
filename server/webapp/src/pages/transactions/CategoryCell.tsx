import { useUpdateTransaction } from "@/api/transactions";
import { toast } from "@/components/ui/toast";

import { CategoryPicker } from "@/components/CategoryPicker";
import { Button } from "@/components/ui/button";
import { useUndo } from "@/undo/UndoProvider";

import type { CatGroup } from "./filters";

/** Setting a category also teaches the server's payee memory, so the next row from this payee arrives categorised. */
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
  const setCategory = useUpdateTransaction();
  const { trackTxnCategory } = useUndo();

  function choose(nextId: string | null) {
    if (nextId === categoryId) return;
    setCategory.mutate(
      { id: transactionId, patch: { categoryId: nextId } },
      {
        onError: (error) => toast.add({ title: error.message, type: "error" }),
        onSuccess: () => {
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
        className="h-auto max-w-full justify-start whitespace-normal text-start wrap-anywhere rounded-md border-0 p-0 font-normal text-muted-foreground"
        data-empty={!categoryName || undefined} />} />
    </span>
  );
}
