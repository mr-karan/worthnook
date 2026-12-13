import type { BudgetCategoryPlan } from "@/api/budget";
import { cn } from "@/lib/utils";

const FILL: Record<"under" | "met" | "over", string> = {
  under: "bg-positive",
  met: "bg-met",
  over: "bg-destructive",
};

/**
 * Spending against what the category had this month, as the server decided it: green under, blue met, red over.
 * An overspent bar fills the track in red and ticks where 100% of the budget fell; it never grows past its track.
 */
export function SpendBar({ category }: { category: BudgetCategoryPlan }) {
  const { state, percent } = category.spend;
  if (state === "none" || (state === "under" && category.spendingCents <= 0)) return null;
  const width = state === "over" ? 100 : Math.min(100, Math.max(0, percent ?? 0));
  // Where the budget ended inside a full red track: budget over spending, as a share of the track.
  const tick = state === "over" && percent !== null && percent > 0 ? (100 * 100) / percent : null;
  return (
    <div data-slot="spend-bar" data-state={state} className="absolute inset-be-1.5 end-2 h-1 w-20 rounded-full bg-muted"
      title={percent === null ? "No budget" : `${percent}% of budget spent`} aria-hidden="true">
      <div className={cn("absolute inset-y-0 start-0 rounded-full", FILL[state])} style={{ width: `${width}%` }} />
      {tick !== null ? (
        <div className="absolute -inset-y-0.5 w-0.5 bg-foreground" style={{ insetInlineStart: `${tick}%` }} />
      ) : null}
    </div>
  );
}
