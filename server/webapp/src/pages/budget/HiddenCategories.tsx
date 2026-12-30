import type { BudgetCategoryPlan } from "@/api/budget";
import { useUpdateCategory } from "@/api/categories";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { fmtCents } from "@/lib/money";
import { useUndo } from "@/undo/UndoProvider";

export function useShowAgain() {
  const update = useUpdateCategory();
  const { trackChange } = useUndo();
  const showAgain = ({ id, name }: { id: string; name: string }) => update.mutate({ id, hidden: false }, {
    onSuccess: ({ changeId }) => { if (changeId !== null) trackChange({ changeId, label: `${name} shown again` }); },
    onError: (error) => toast.add({ title: error.message || "Could not save. Try again.", type: "error" }),
  });
  return { showAgain, isPending: update.isPending };
}

/** `rows` are this month's figures. A hidden category still counts in the plan's totals, so its spending is named here. */
export function HiddenCategories({ categories, rows }: { categories: { id: string; name: string }[]; rows: BudgetCategoryPlan[] }) {
  const { showAgain, isPending } = useShowAgain();
  if (categories.length === 0) return null;
  const spent = new Map(rows.map((row) => [row.categoryId, row.spendingCents]));
  return (
    <details className="mt-4 surface p-4 text-sm">
      <summary className="focus-ring cursor-pointer rounded-sm font-semibold hover:underline active:opacity-75">Hidden categories ({categories.length})</summary>
      <ul className="mt-2">
        {categories.map((category) => (
          <li key={category.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1">
            <span className="min-w-0 wrap-anywhere">{category.name}
              {spent.get(category.id) ? <span className="text-muted-foreground"> · {fmtCents(spent.get(category.id)!)} spent this month</span> : null}
            </span>
            <Button variant="outline" size="sm" aria-label={`Show ${category.name} again`} disabled={isPending} onClick={() => showAgain(category)}>Show again</Button>
          </li>
        ))}
      </ul>
    </details>
  );
}
