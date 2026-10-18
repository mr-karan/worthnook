import type { ReactNode } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, Rectangle, Scatter, ScatterChart, XAxis, YAxis, ZAxis, type BarShapeProps } from "recharts";

import { type RecurringReport, useRecurringReport } from "@/api/reports_recurring";
import { Panel } from "@/components/Panel";
import { ErrorState } from "@/components/states";
import { type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { shortDate } from "@/lib/dates";
import { fmtCents, fmtCompact } from "@/lib/money";
import { LineSwatch } from "./LegendSwatch";
import { dateAfter, dayOffset, recurringFlagText, shortMonth } from "./recurring";
import type { InsightsSectionProps } from "./types";

const UPCOMING_DAYS = 30;

const COMMITTED_DASH = "4 3";

// The strip contrasts payments with income, so it uses the in/out pair, not the ramp.
function PaymentSwatch() {
  return <span data-slot="scheduled-payment-swatch" data-encoding="outlined-square" aria-hidden="true"
    className="size-3 rounded-[2px] border border-dashed border-foreground bg-muted-foreground" />;
}

function IncomeSwatch() {
  return <span data-slot="scheduled-income-swatch" data-encoding="solid-circle" aria-hidden="true"
    className="size-3 rounded-full" style={{ backgroundColor: "var(--money-in)" }} />;
}

const timelineConfig = {
  out: { label: "Scheduled payment", color: "var(--muted-foreground)", icon: PaymentSwatch },
  in: { label: "Scheduled income", color: "var(--money-in)", icon: IncomeSwatch },
} satisfies ChartConfig;

const monthlyConfig = {
  actualCents: { label: "Paid to scheduled payees", color: "var(--muted-foreground)", icon: PaymentSwatch },
  committedCents: {
    label: "Current schedules, per month", color: "var(--foreground)",
    icon: () => <LineSwatch colour="var(--foreground)" dash={COMMITTED_DASH} />,
  },
} satisfies ChartConfig;

type Upcoming = RecurringReport["upcoming"][number];
interface TimelinePoint { day: number; lane: number; size: number; occurrence: Upcoming }

function isTimelinePoint(value: unknown): value is TimelinePoint {
  return typeof value === "object" && value !== null && "occurrence" in value && "day" in value;
}

function TooltipBox({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-w-32 gap-1 rounded-xl bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-lg ring-1 ring-foreground/5">
      {children}
    </div>
  );
}

/** Points are schedule plans, not posted transactions. */
function UpcomingStrip({ report }: { report: RecurringReport }) {
  const points = (lane: "out" | "in"): TimelinePoint[] => report.upcoming
    .filter((row) => (row.amountCents < 0) === (lane === "out"))
    .map((occurrence) => ({
      day: dayOffset(report.asOf, occurrence.date), lane: lane === "out" ? 1 : 0,
      size: Math.abs(occurrence.amountCents), occurrence,
    }));
  const payments = points("out");
  const income = points("in");
  if (report.upcoming.length === 0) {
    return <p className="text-sm text-muted-foreground">No schedules due in the next {UPCOMING_DAYS} days.</p>;
  }
  return (
    <ChartContainer config={timelineConfig} className="aspect-auto h-40 w-full" role="group" aria-label="Scheduled dates, next 30 days">
      <ScatterChart margin={{ top: 8, right: 20, bottom: 0, left: 24 }}>
        <CartesianGrid horizontal={false} />
        <XAxis type="number" dataKey="day" domain={[0, UPCOMING_DAYS - 1]} ticks={[0, 7, 14, 21, 28]} interval={0}
          tickFormatter={(day: number) => shortDate(dateAfter(report.asOf, day))} tickLine={false} axisLine={false}
          tick={{ fill: "var(--muted-foreground)" }} />
        <YAxis type="number" dataKey="lane" domain={[-0.5, 1.5]} hide />
        <ZAxis type="number" dataKey="size" range={[40, 480]} />
        <ChartTooltip cursor={false} content={({ active, payload }) => {
          const point = payload?.[0]?.payload;
          if (!active || !isTimelinePoint(point)) return null;
          const { occurrence } = point;
          return (
            <TooltipBox>
              <span className="font-medium">{occurrence.payeeName ?? "Scheduled payment"}</span>
              <span className="text-muted-foreground">{shortDate(occurrence.date)} · {occurrence.accountName}</span>
              <span className="font-mono tabular-nums">
                {fmtCents(Math.abs(occurrence.amountCents))} {occurrence.amountCents < 0 ? "due out" : "expected in"}
              </span>
            </TooltipBox>
          );
        }} />
        <ChartLegend content={<ChartLegendContent nameKey="value" />}
          itemSorter={(item) => Object.keys(timelineConfig).indexOf(String(item.value))} />
        <Scatter name="out" data={payments} fill="var(--color-out)" fillOpacity={0.75}
          shape="square" stroke="var(--foreground)" strokeWidth={1} />
        <Scatter name="in" data={income} fill="var(--color-in)" fillOpacity={0.75} shape="circle" />
      </ScatterChart>
    </ChartContainer>
  );
}

function MonthlyTotals({ report }: { report: RecurringReport }) {
  const byMonth = new Map(report.monthly.map((row) => [row.month, row]));
  // An all-zero series gives Recharts a zero-height domain, which it draws as
  // a column of identical "₹0" ticks.
  if (report.monthly.every((row) => row.actualCents === 0 && row.committedCents === 0)) {
    return <p className="text-sm text-muted-foreground">No spending on scheduled payees in these months.</p>;
  }
  return (
    <ChartContainer config={monthlyConfig} className="aspect-auto h-56 w-full" role="group" aria-label="Spending on scheduled payees, last 12 months">
      <ComposedChart data={report.monthly} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="month" tickFormatter={shortMonth} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={8}
          tick={{ fill: "var(--muted-foreground)" }} />
        <YAxis tickFormatter={(cents: number) => fmtCompact(cents)} tickLine={false} axisLine={false} width={48}
          tick={{ fill: "var(--muted-foreground)" }} />
        <ChartTooltip content={({ active, label }) => {
          const row = typeof label === "string" ? byMonth.get(label) : undefined;
          if (!active || !row) return null;
          return (
            <TooltipBox>
              <span className="font-medium">{shortMonth(row.month)} {row.month.slice(0, 4)}</span>
              <span className="font-mono tabular-nums">
                {row.actualCents < 0 ? `${fmtCents(-row.actualCents)} net refund` : `${fmtCents(row.actualCents)} paid`}
              </span>
              <span className="text-muted-foreground">{fmtCents(row.committedCents)} scheduled per month</span>
            </TooltipBox>
          );
        }} />
        <ChartLegend content={<ChartLegendContent />}
          itemSorter={(item) => Object.keys(monthlyConfig).indexOf(String(item.dataKey))} />
        <Bar dataKey="actualCents" fill="var(--color-actualCents)" radius={3}
          shape={(props: BarShapeProps) => <Rectangle {...props} stroke="var(--foreground)" strokeDasharray="2 2" strokeWidth={1} />} />
        <Line dataKey="committedCents" type="step" stroke="var(--color-committedCents)" strokeWidth={2}
          strokeDasharray={COMMITTED_DASH} dot={false} activeDot={false} />
      </ComposedChart>
    </ChartContainer>
  );
}

/** The flags are questions for a person and change nothing. */
export function RecurringTimeline({ period }: InsightsSectionProps) {
  // A schedule knows only its next date, so this reads from today in any period.
  const query = useRecurringReport(period.today);
  return (
    <Panel title="Recurring payments">
      {query.isError ? (
        <ErrorState title="Could not load recurring payments." message={query.error.message} onRetry={() => void query.refetch()} />
      ) : query.isLoading || !query.data ? (
        <Skeleton className="h-72 w-full" />
      ) : (
        <div className="flex flex-col gap-5">
          <section className="flex flex-col gap-2" aria-label="Next 30 days">
            <h3 className="text-sm font-medium">Next {UPCOMING_DAYS} days from {shortDate(query.data.asOf)}</h3>
            <UpcomingStrip report={query.data} />
          </section>
          <section className="flex flex-col gap-2" aria-label="Last 12 months">
            <h3 className="text-sm font-medium">Last 12 months</h3>
            <MonthlyTotals report={query.data} />
          </section>
          {query.data.flags.length > 0 ? (
            <section className="flex flex-col gap-2" aria-label="Possible changes">
              <h3 className="text-sm font-medium">Possible changes</h3>
              <ul className="flex flex-col gap-1.5 text-sm">
                {query.data.flags.map((flag) => (
                  <li key={`${flag.kind}-${flag.recurrenceId}`} className={flag.kind === "price_change" ? "text-warning" : "text-muted-foreground"}>
                    {recurringFlagText(flag)}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </Panel>
  );
}
