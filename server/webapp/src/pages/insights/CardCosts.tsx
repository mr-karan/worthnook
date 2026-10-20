import { Bar, BarChart, XAxis, YAxis } from "recharts";

import { CARD_COST_KINDS, useCardCosts, type CardCostKind } from "@/api/reports_card_costs";
import { Panel } from "@/components/Panel";
import { ErrorState } from "@/components/states";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { BAR_UP, CHART_COLOUR } from "@/lib/chartTheme";
import { shiftMonth } from "@/lib/dates";
import { fmtCents, fmtCompact } from "@/lib/money";
import { formatRegisterDate } from "@/pages/transactions/filters";
import type { InsightsSectionProps } from "./types";

const MONTHS = 6;

const COST_LABEL: Record<CardCostKind, string> = {
  interest: "Interest and finance charges",
  late_fee: "Late fees",
  forex: "Forex markup and DCC",
  annual_fee: "Annual and membership fees",
  processing_fee: "EMI processing fees",
  gst: "GST on charges",
};

const chartConfig = {
  totalCents: { label: "Charges", color: CHART_COLOUR.out },
} satisfies ChartConfig;

/** Six calendar months to the end of the shown period, never past today. */
function costWindow(period: InsightsSectionProps["period"]) {
  const endDate = period.endDate < period.today ? period.endDate : period.today;
  return { startDate: `${shiftMonth(endDate.slice(0, 7), 1 - MONTHS)}-01`, endDate };
}

export function CardCosts({ period }: InsightsSectionProps) {
  const range = costWindow(period);
  const query = useCardCosts(range.startDate, range.endDate);

  return (
    <Panel title="Cost of credit">
      {query.isError ? (
        <ErrorState title="Could not load card charges." message={query.error.message} onRetry={() => void query.refetch()} />
      ) : query.isLoading || !query.data ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            <strong className="text-lg font-semibold text-foreground tabular-nums">{fmtCents(query.data.totalCents)}</strong>{" "}
            in interest and fees, {formatRegisterDate(query.data.startDate)} to {formatRegisterDate(query.data.endDate)}
          </p>
          {query.data.cards.length === 0 ? (
            <p className="text-sm text-muted-foreground">No card charges in this time.</p>
          ) : (
            <>
              <ChartContainer config={chartConfig} className="aspect-auto h-28 w-full">
                <BarChart data={query.data.months} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} accessibilityLayer>
                  <XAxis dataKey="month" tickLine={false} axisLine={false} interval={0}
                    tickFormatter={(value: string) => formatRegisterDate(`${value}-01`, { month: "short" })} />
                  <YAxis width={48} tickLine={false} axisLine={false} tickCount={3} tickFormatter={(value: number) => fmtCompact(value)} />
                  <ChartTooltip cursor={false} content={
                    <ChartTooltipContent hideIndicator
                      labelFormatter={(label) => formatRegisterDate(`${String(label)}-01`, { month: "long", year: "numeric" })}
                      formatter={(value) => <span className="font-mono tabular-nums">{fmtCents(Number(value))}</span>} />
                  } />
                  <Bar dataKey="totalCents" fill="var(--color-totalCents)" radius={BAR_UP} />
                </BarChart>
              </ChartContainer>
              <div className="grid gap-4 sm:grid-cols-2">
                <ul className="flex flex-col divide-y text-sm" aria-label="Charges by kind">
                  {CARD_COST_KINDS.filter((kind) => query.data.byKind[kind] !== 0).map((kind) => (
                    <li key={kind} className="flex items-baseline justify-between gap-3 py-1.5">
                      <span>{COST_LABEL[kind]}</span>
                      <span className="tabular-nums">{fmtCents(query.data.byKind[kind])}</span>
                    </li>
                  ))}
                </ul>
                <ul className="flex flex-col divide-y text-sm" aria-label="Charges by card">
                  {query.data.cards.map((card) => (
                    <li key={card.accountId} className="flex items-baseline justify-between gap-3 py-1.5">
                      <span className="truncate">{card.name}</span>
                      <span className="tabular-nums">{fmtCents(card.totalCents)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </div>
      )}
    </Panel>
  );
}
