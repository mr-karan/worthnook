import type { UseQueryResult } from "@tanstack/react-query";

import { fmtCents, fmtCentsSigned } from "@/lib/money";
import { cn } from "@/lib/utils";
import { Figure } from "@/components/Figure";
import type { NetPositionResponse } from "@/api/netPosition";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState } from "@/components/states";
import { formatPeriodDate } from "../overview/periodDates";

/** Every figure is the server's (`GET /net-position`); this adds nothing up. */
export function NetPositionSummary({ query }: { query: UseQueryResult<NetPositionResponse> }) {
  if (query.isError) {
    return <ErrorState message="Could not load the net position." onRetry={() => void query.refetch()} />;
  }
  if (!query.data) return <Skeleton className="h-28 w-full" />;
  const { netCents, assetsCents, debtsCents, months } = query.data;
  const previous = months.length > 1 ? months[months.length - 2] : undefined;
  return (
    <section aria-labelledby="net-position-heading" data-slot="net-position"
      className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
      <div className="flex flex-col gap-2">
        <h2 id="net-position-heading" className="eyebrow">Net position</h2>
        <p data-slot="net-position-net" className={cn("text-5xl leading-none font-light", netCents < 0 && "text-destructive")}>
          <Figure cents={netCents} />
        </p>
        {previous ? (
          <p className="text-sm text-muted-foreground">
            Net position on {formatPeriodDate(previous.asOf)}: <span className="tabular-nums">{fmtCentsSigned(previous.netCents)}</span>
          </p>
        ) : null}
      </div>
      <dl className="flex gap-10">
        <div className="flex flex-col gap-1.5">
          <dt className="eyebrow">Assets</dt>
          <dd data-slot="net-position-assets" className="figure text-2xl">{fmtCents(assetsCents)}</dd>
        </div>
        <div className="flex flex-col gap-1.5">
          <dt className="eyebrow">Debts</dt>
          <dd data-slot="net-position-debts" className="figure text-2xl">{fmtCents(debtsCents)}</dd>
        </div>
      </dl>
      <p className="basis-full text-xs text-muted-foreground">
        What you own minus what you owe: bank and cash accounts and tracked assets, minus cards, loans and tracked liabilities. Investments are not counted.
      </p>
    </section>
  );
}
