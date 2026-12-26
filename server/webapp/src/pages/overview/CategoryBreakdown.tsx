import { Link } from "react-router";

import type { OverviewResponse } from "@/api/overview";
import { CategoryMark } from "@/components/CategoryMark";
import { Panel } from "@/components/Panel";
import { buttonVariants } from "@/components/ui/button";
import { moneyColumn } from "@/lib/money";
import { activityEvidenceUrl } from "./evidence";

/** Draw shares only when refunds leave every category inside the total. */
export function CategoryBreakdown({ data }: { data: OverviewResponse }) {
  const { period: range, categories, flows: { spendingCents: total }, otherCategoryCents } = data;
  const rows = otherCategoryCents === 0 ? categories : [
    ...categories, { categoryId: undefined, name: "Other categories", cents: otherCategoryCents },
  ];
  const amount = moneyColumn(rows.map(row => row.cents));
  const proportional = total > 0 && rows.every((row) => row.cents >= 0 && row.cents <= total);
  return (
    <Panel data-slot="overview-categories" title="Where it went"
      right={<Link to={activityEvidenceUrl(range, "spending")} className={buttonVariants({ variant: "ghost", size: "sm" })}>All spending</Link>}>
      {rows.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">No spending in this period.</p>
      ) : (
        <div className="flex flex-col">
          {rows.map((row, index) => {
            const content = (
              <div className="grid min-h-12 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 py-2 text-sm">
                <CategoryMark name={row.name} />
                <span className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="wrap-anywhere font-medium">{row.name}</span>
                  <span className="flex shrink-0 items-baseline gap-2">
                    {row.cents < 0 ? <span className="text-xs font-medium text-money-in">Net refund</span> : null}
                    <strong className="font-medium tabular-nums">{amount(Math.abs(row.cents))}</strong>
                  </span>
                </span>
                {proportional ? (
                  <span aria-hidden="true" className="col-start-2 h-1.5 overflow-clip rounded-full bg-muted">
                    <span data-slot="overview-row-bar" className="block h-full rounded-full"
                      style={{ width: `${(row.cents / total) * 100}%`, backgroundColor: row.categoryId === undefined ? "var(--chart-other)" : `var(--cat-${(index % 8) + 1})` }} />
                  </span>
                ) : null}
              </div>
            );
            return row.categoryId === undefined ? (
              <div data-slot="overview-row" key="other">{content}</div>
            ) : (
              <Link data-slot="overview-row" key={row.categoryId ?? "uncategorised"} to={activityEvidenceUrl(range, "spending", row.categoryId)}
                className="focus-ring block rounded-lg hover:bg-muted/60">{content}</Link>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
