import { useUpdateTransaction } from "@/api/transactions";
import { toast } from "@/components/ui/toast";

import { CategoryPicker } from "@/components/CategoryPicker";
import { Button } from "@/components/ui/button";
import { useUndo } from "@/undo/UndoProvider";

import type { CatGroup } from "./filters";

/** Setting a category also teaches the server's payee memory, so the next row from this payee arrives categorised. */
export function CategoryCell({
  transactionId,
  entry,
  categoryId,
  categoryName,
  groups,
}: {
  transactionId: string;
  /** Which transaction it is, for someone who hears one button at a time. */
  entry: string;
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

  const name = categoryName ?? "Uncategorised";
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1">
    <CategoryPicker value={categoryId} groups={groups} onChange={choose} disabled={setCategory.isPending}
      label={name}
      trigger={<Button type="button" variant="quiet" size="bare-xs" aria-label={`${name}, category for ${entry}`}
        className="relative max-w-full wrap-anywhere after:absolute after:-inset-1"
        data-empty={!categoryName || undefined} />} />
    </span>
  );
}
