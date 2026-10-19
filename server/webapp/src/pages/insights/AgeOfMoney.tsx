import { CartesianGrid, Line, LineChart, ReferenceDot, XAxis, YAxis } from "recharts";

import type { AgeOfMoneyReport } from "@/api/insights";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { AXIS_LABEL, CHART_COLOUR, DOT, HIGHLIGHT_DOT, LINE_WIDTH } from "@/lib/chartTheme";
import { formatPeriodDate } from "../overview/periodDates";
import { monthLabel, monthTick } from "./insightsFilters";
import { EYEBROW, ReportLayout } from "./reportParts";

// Older money is a gain, so the history wears money-in like the headline figure.
const config = { days: { label: "Age of Money", color: CHART_COLOUR.in } } satisfies ChartConfig;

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
              As of {formatPeriodDate(report.asOf)}. The average number of days money stayed in your accounts before your last ten payments spent it.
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
            label={{ value: "Days", angle: -90, position: "insideLeft", ...AXIS_LABEL }} />
          <ChartTooltip content={<ChartTooltipContent labelFormatter={(label) => monthLabel(String(label))}
            formatter={(value) => (
              <div className="flex w-full justify-between gap-4">
                <span className="text-muted-foreground">Age of Money</span>
                <span className="font-mono tabular-nums">{days(Number(value))}</span>
              </div>
            )} />} />
          <Line dataKey="days" type="linear" stroke="var(--color-days)" strokeWidth={LINE_WIDTH.primary} connectNulls={false} isAnimationActive={false}
            dot={{ ...DOT, fill: "var(--color-days)" }} />
          {latest ? (
            <ReferenceDot x={latest.month} y={latest.days} {...HIGHLIGHT_DOT} fill={CHART_COLOUR.in} />
          ) : null}
        </LineChart>
      </ChartContainer>
    </div>
  );
  return <ReportLayout label="Age of Money" chart={chart} />;
}
