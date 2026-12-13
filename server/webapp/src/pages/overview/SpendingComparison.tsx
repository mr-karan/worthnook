import { Link } from "react-router";
import { ChevronDown } from "lucide-react";

import type { OverviewResponse } from "@/api/overview";
import { Button } from "@/components/ui/button";
import { fmtCents } from "@/lib/money";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { activityEvidenceUrl } from "./evidence";
import { formatPeriodRange } from "./periodDates";

export function SpendingComparison({ data }: { data: OverviewResponse }) {
  const { comparison, period } = data;
  const { days, current, previous, shortened } = period.comparison;
  if (!comparison.available) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Comparison unavailable. {comparison.reason}
      </p>
    );
  }
  const { deltaCents } = comparison;
  if (deltaCents === null) return null;
  const currentSpend = comparison.currentSpendingCents;
  const lastSpend = comparison.previousSpendingCents;
  const high = Math.max(currentSpend, lastSpend);
  const caption = deltaCents === 0 ? "Same as the previous period."
      : `${fmtCents(Math.abs(deltaCents))} ${deltaCents > 0 ? "more" : "less"} than the previous period.`;
  return (
    <section className="flex flex-col gap-2" aria-label="Spending vs previous month">
      <h2 className="eyebrow">Spending vs last month</h2>
      {currentSpend >= 0 && lastSpend >= 0 && high > 0 && (
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2 gap-y-1.5 text-xs tabular-nums">
          {([["Selected", currentSpend], ["Previous", lastSpend]] as const).map(([label, cents]) => (
            <div key={label} className="col-span-full grid grid-cols-subgrid items-center">
              <span>{label}</span>
              <span className="h-2 rounded-full bg-muted">
                <span className={label === "Selected" ? "block h-full rounded-full bg-primary" : "block h-full rounded-full bg-muted-foreground"}
                  style={{ width: (100 * cents / high) + "%" }} />
              </span>
              <span className="text-end">{fmtCents(cents)}</span>
            </div>
          ))}
        </div>
      )}
      <p className="text-sm text-muted-foreground">{caption}</p>
      <Collapsible>
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" />}>
          First {days} {days === 1 ? "day" : "days"} of each{" "}
          month
          <ChevronDown data-icon="inline-end" className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden="true" />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-2 flex flex-col gap-2">
          {shortened ? (
            <p className="text-sm text-muted-foreground">
              The previous period is shorter. The spending figure covers the full period.
            </p>
          ) : null}
          <div className="flex flex-col gap-1">
            <Link
              to={activityEvidenceUrl(current, "spending")}
              className="flex items-baseline justify-between gap-4 rounded-md py-1 text-sm hover:underline"
            >
              <span className="text-muted-foreground">
                Selected period · {formatPeriodRange(current.startDate, current.endDate)}
              </span>
              <strong className="tabular-nums">{fmtCents(comparison.currentSpendingCents)}</strong>
            </Link>
            <Link
              to={activityEvidenceUrl(previous, "spending")}
              className="flex items-baseline justify-between gap-4 rounded-md py-1 text-sm hover:underline"
            >
              <span className="text-muted-foreground">
                Previous period · {formatPeriodRange(previous.startDate, previous.endDate)}
              </span>
              <strong className="tabular-nums">{fmtCents(comparison.previousSpendingCents)}</strong>
            </Link>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
