import { Link } from "react-router";

import type { BreakdownResponse } from "@/api/overview";
import { CategoryMark } from "@/components/CategoryMark";
import { Panel } from "@/components/Panel";
import { buttonVariants } from "@/components/ui/button";
import type { DateRange } from "@/lib/dates";
import { fmtCents } from "@/lib/money";
import { activityEvidenceUrl } from "./evidence";

const SHOWN = 6;

interface Row {
  key: string;
  /** A category id, `null` for Uncategorised, `undefined` for the folded remainder. */
  categoryId: string | null | undefined;
  name: string;
  cents: number;
}

/** Rows are net of refunds; a bar is drawn only where the share of spending is a real proportion. */
export function CategoryBreakdown({ data, range }: { data: BreakdownResponse; range: DateRange }) {
  const ranked = data.categories.filter((row) => row.spendingCents !== 0);
  const rows: Row[] = ranked.slice(0, SHOWN).map((row) => ({ key: row.categoryId ?? "uncategorised", categoryId: row.categoryId, name: row.name, cents: row.spendingCents }));
  const rest = ranked.slice(SHOWN);
  if (rest.length > 0) rows.push({ key: "__other", categoryId: undefined, name: "Other categories", cents: rest.reduce((sum, row) => sum + row.spendingCents, 0) });
  const total = data.spendingCents;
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
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate font-medium">{row.name}</span>
                  <span className="flex shrink-0 items-baseline gap-2">
                    {row.cents < 0 ? <span className="text-xs font-medium text-money-in">Net refund</span> : null}
                    <strong className="font-medium tabular-nums">{fmtCents(Math.abs(row.cents))}</strong>
                  </span>
                </span>
                {proportional ? (
                  <span aria-hidden="true" className="col-start-2 h-2 overflow-hidden rounded-full bg-muted">
                    <span data-slot="overview-row-bar" className="block h-full rounded-full"
                      style={{ width: `${(row.cents / total) * 100}%`, backgroundColor: row.categoryId === undefined ? "var(--chart-other)" : `var(--cat-${(index % 8) + 1})` }} />
                  </span>
                ) : null}
              </div>
            );
            return row.categoryId === undefined ? (
              <div data-slot="overview-row" key={row.key}>{content}</div>
            ) : (
              <Link data-slot="overview-row" key={row.key} to={activityEvidenceUrl(range, "spending", row.categoryId)}
                className="focus-ring -mx-2 block rounded-lg px-2 hover:bg-muted/60">{content}</Link>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
