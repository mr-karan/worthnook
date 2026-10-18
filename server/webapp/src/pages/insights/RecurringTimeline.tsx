import type { ReactNode } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, Scatter, ScatterChart, XAxis, YAxis, ZAxis } from "recharts";

import { type RecurringReport, useRecurringReport } from "@/api/reports_recurring";
import { Panel } from "@/components/Panel";
import { ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { type ChartConfig, ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { shortDate } from "@/lib/dates";
import { BAR_UP, CHART_COLOUR, LINE_WIDTH, REFERENCE_DASH } from "@/lib/chartTheme";
import { fmtCents, fmtCompact } from "@/lib/money";
import { cn } from "@/lib/utils";
import { LineSwatch } from "./LegendSwatch";
import { dateAfter, dayOffset, recurringFlagText, shortMonth } from "./recurring";
import type { InsightsSectionProps } from "./types";

const UPCOMING_DAYS = 30;
/** A payment this close reads as due soon, the window CardCycles uses for statements. */
const DUE_SOON_DAYS = 7;

// Payments and income differ by shape as well as by the in/out pair.
function PaymentSwatch() {
  return <span data-slot="scheduled-payment-swatch" data-encoding="solid-square" aria-hidden="true"
    className="size-3 rounded-[2px]" style={{ backgroundColor: CHART_COLOUR.out }} />;
}

function IncomeSwatch() {
  return <span data-slot="scheduled-income-swatch" data-encoding="solid-circle" aria-hidden="true"
    className="size-3 rounded-full" style={{ backgroundColor: CHART_COLOUR.in }} />;
}

const timelineConfig = {
  out: { label: "Scheduled payment", color: CHART_COLOUR.out, icon: PaymentSwatch },
  in: { label: "Scheduled income", color: CHART_COLOUR.in, icon: IncomeSwatch },
} satisfies ChartConfig;

const monthlyConfig = {
  actualCents: { label: "Paid to scheduled payees", color: CHART_COLOUR.out, icon: PaymentSwatch },
  committedCents: {
    label: "Current schedules, per month", color: CHART_COLOUR.ink,
    icon: () => <LineSwatch colour={CHART_COLOUR.ink} dash={REFERENCE_DASH} />,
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
          />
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
        <Scatter name="out" data={payments} fill="var(--color-out)" shape="square" />
        <Scatter name="in" data={income} fill="var(--color-in)" shape="circle" />
      </ScatterChart>
    </ChartContainer>
  );
}

/** Each upcoming date as a row with a due chip; the chip word carries the state. */
function UpcomingList({ report }: { report: RecurringReport }) {
  if (report.upcoming.length === 0) return null;
  return (
    <ul className="flex flex-col divide-y border-y text-sm" aria-label="Upcoming schedule dates">
      {report.upcoming.map((occurrence) => {
        const days = dayOffset(report.asOf, occurrence.date);
        const out = occurrence.amountCents < 0;
        const when = days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
        return (
          <li key={`${occurrence.recurrenceId}-${occurrence.date}`}
            className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 py-2">
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{occurrence.payeeName ?? (out ? "Scheduled payment" : "Scheduled income")}</span>
              <span className="truncate text-xs text-muted-foreground">{shortDate(occurrence.date)} · {occurrence.accountName}</span>
            </span>
            <Badge variant={out && days <= DUE_SOON_DAYS ? "soft-warning" : out ? "secondary" : "soft-in"}>
              {out ? `Due ${when}` : `Expected ${when}`}
            </Badge>
            <span className={cn("w-24 text-right tabular-nums", !out && "text-money-in")}>{fmtCents(Math.abs(occurrence.amountCents))}</span>
          </li>
        );
      })}
    </ul>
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
          />
        <YAxis tickFormatter={(cents: number) => fmtCompact(cents)} tickLine={false} axisLine={false} width={56}
          />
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
        <Bar dataKey="actualCents" fill="var(--color-actualCents)" radius={BAR_UP} isAnimationActive={false} />
        <Line dataKey="committedCents" type="step" stroke="var(--color-committedCents)" strokeWidth={LINE_WIDTH.primary}
          strokeDasharray={REFERENCE_DASH} dot={false} activeDot={false} />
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
            <UpcomingList report={query.data} />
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
