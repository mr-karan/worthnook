import { CartesianGrid, Line, LineChart, ReferenceDot, XAxis, YAxis } from "recharts";

import type { AgeOfMoneyReport } from "@/api/insights";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { formatPeriodDate } from "../overview/periodDates";
import { monthLabel, monthTick } from "./insightsFilters";
import { EYEBROW, ReportLayout } from "./reportParts";

// The history is neutral ink; only the current figure and its point wear money-in.
const config = { days: { label: "Age of Money", color: "var(--chart-3)" } } satisfies ChartConfig;

function days(value: number): string {
  return `${value} ${value === 1 ? "day" : "days"}`;
}

export function AgeOfMoney({ report }: { report: AgeOfMoneyReport }) {
  const withYear = report.startMonth.slice(0, 4) !== report.endMonth.slice(0, 4);
  const latest = report.months.flatMap((month) => month.days === null ? [] : [{ month: month.month, days: month.days }]).at(-1);
  const chart = (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className={EYEBROW}>Age of Money</p>
        {report.days === null ? (
          <p className="text-sm text-muted-foreground">Age of Money shows after money comes in and some of it is spent.</p>
        ) : (
          <>
            <p className="figure text-6xl font-light text-money-in">{days(report.days)}</p>
            <p className="text-sm text-muted-foreground">
              As of {formatPeriodDate(report.asOf)}. The average age of the money in your last ten cash outflows.
            </p>
          </>
        )}
      </div>
      <ChartContainer config={config} className="aspect-auto h-64 w-full" role="img"
        aria-label={`Age of Money at each month end, ${report.months.length} months`}>
        <LineChart data={report.months} margin={{ top: 8, right: 16, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="month" tickFormatter={(month: string) => monthTick(month, withYear)} tickLine={false} axisLine={false} minTickGap={12} padding={{ left: 12, right: 12 }} />
          <YAxis tickFormatter={(value: number) => `${value}`} tickLine={false} axisLine={false} width={40} allowDecimals={false}
            label={{ value: "Days", angle: -90, position: "insideLeft", fill: "var(--muted-foreground)", fontSize: 12 }} />
          <ChartTooltip content={<ChartTooltipContent labelFormatter={(label) => monthLabel(String(label))}
            formatter={(value) => (
              <div className="flex w-full justify-between gap-4">
                <span className="text-muted-foreground">Age of Money</span>
                <span className="font-mono tabular-nums">{days(Number(value))}</span>
              </div>
            )} />} />
          <Line dataKey="days" type="linear" stroke="var(--color-days)" strokeWidth={2} connectNulls={false} isAnimationActive={false}
            dot={{ r: 3, fill: "var(--color-days)", stroke: "var(--card)", strokeWidth: 1.5 }} />
          {latest ? (
            <ReferenceDot x={latest.month} y={latest.days} r={5} fill="var(--money-in)" stroke="var(--card)" strokeWidth={2} />
          ) : null}
        </LineChart>
      </ChartContainer>
    </div>
  );
  return <ReportLayout label="Age of Money" chart={chart} />;
}
