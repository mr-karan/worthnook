import { Link } from "react-router";

import type { OverviewResponse } from "@/api/overview";
import { fmtCents, moneyColumn } from "@/lib/money";
import { activityEvidenceUrl } from "./evidence";
import { formatPeriodRange } from "./periodDates";

export function SpendingComparison({ data }: { data: OverviewResponse }) {
  const { comparison, period } = data;
  const { current, previous, shortened } = period.comparison;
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
  const amount = moneyColumn([currentSpend, lastSpend]);
  return (
    <section className="flex flex-col gap-2" aria-label="Spending vs previous month">
      <h2 className="eyebrow">Spending vs last month</h2>
      {([[current, currentSpend], [previous, lastSpend]] as const).map(([range, cents]) => (
        <Link key={range.startDate} to={activityEvidenceUrl(range, "spending")}
          className="focus-ring grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 rounded text-sm tabular-nums hover:underline">
          <span>{formatPeriodRange(range.startDate, range.endDate)}</span>
          <strong>{amount(cents)}</strong>
          {currentSpend >= 0 && lastSpend >= 0 && high > 0 &&
            <span className="col-span-full h-1.5 rounded-full bg-muted">
              <span className="block h-full rounded-full bg-primary" style={{ width: (100 * cents / high) + "%" }} />
            </span>}
        </Link>
      ))}
      <p className="text-sm text-muted-foreground">
        {deltaCents === 0 ? "No change" : fmtCents(Math.abs(deltaCents)) + (deltaCents > 0 ? " more" : " less")}
        {shortened && ". The previous month was shorter, so we compare the same number of days."}
      </p>
    </section>
  );
}
