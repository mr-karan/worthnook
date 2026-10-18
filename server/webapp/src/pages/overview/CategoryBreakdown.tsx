import { Link } from "react-router";

import type { OverviewResponse } from "@/api/overview";
import { CategoryMark } from "@/components/CategoryMark";
import { Panel } from "@/components/Panel";
import { buttonVariants } from "@/components/ui/button";
import { categoryColours, CHART_COLOUR } from "@/lib/chartTheme";
import { fmtCents } from "@/lib/money";
import { activityEvidenceUrl } from "./evidence";
import { categoryBars, CATEGORY_BAR_RELATIVE_COPY } from "./categoryBars";

/** A net-credit row is labelled a refund, never drawn as spending. */
export function CategoryBreakdown({ data }: { data: OverviewResponse }) {
  const bars = categoryBars(data);
  const colours = categoryColours(bars.rows.map((row) => row.categoryId ?? "none"));
  return (
    <Panel
      data-slot="overview-categories"
      title="Where it went"
      right={
        <Link
          to={activityEvidenceUrl(data.period, "spending")}
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          All spending
        </Link>
      }
    >
      {bars.rows.length === 0 ? (
        <p className="py-4 text-sm text-muted-foreground">No spending in this period.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {bars.basis === "relative" ? (
            <p className="text-xs text-muted-foreground">{CATEGORY_BAR_RELATIVE_COPY}</p>
          ) : null}
          <div className="flex flex-col">
            {bars.rows.map((row, index) => {
              const rowContent = (
                <div className="grid min-h-12 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 border-b py-2 text-sm">
                  <CategoryMark name={row.name} />
                  <span className="flex items-baseline justify-between gap-3">
                    <span className="truncate font-medium">{row.name}</span>
                    <span className="flex shrink-0 items-baseline gap-2">
                      {row.credit ? <span className="text-xs font-medium text-money-in">Net refund</span> : null}
                      <strong className="font-medium tabular-nums">{fmtCents(row.cents)}</strong>
                    </span>
                  </span>
                  {row.fill === null ? null : (
                    <span aria-hidden="true" className="col-start-2 h-1 overflow-hidden rounded-full bg-muted">
                      <span
                        data-slot="overview-row-bar"
                        data-fill={row.fill}
                        className="block h-full rounded-full"
                        style={{ width: `${row.fill * 100}%`, backgroundColor: row.categoryId === undefined ? CHART_COLOUR.other : colours[index] }}
                      />
                    </span>
                  )}
                </div>
              );
              return row.categoryId === undefined ? (
                <div data-slot="overview-row" key={row.key}>{rowContent}</div>
              ) : (
                <Link
                  data-slot="overview-row"
                  key={row.key}
                  to={activityEvidenceUrl(data.period, "spending", row.categoryId)}
                  className="focus-ring block rounded-sm hover:bg-muted/60"
                >
                  {rowContent}
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </Panel>
  );
}
