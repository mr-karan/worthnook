import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts";

import type { TrendsReport } from "@/api/insights";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fmtCents, fmtCompact } from "@/lib/money";
import { formatPeriodRange } from "../overview/periodDates";
import { seriesColour } from "./chartColours";
import { monthLabel, monthTick, type Grouping } from "./insightsFilters";
import { LineSwatch } from "./LegendSwatch";
import { BoxSwatch, fmtChange, ReportLayout, SeriesLegend, Stat } from "./reportParts";

/** Named series in the stack; the rest fold into Other so the stack stays legible. */
const SHOWN_SERIES = 5;
const OTHER = "other";
const OTHER_COLOUR = "color-mix(in oklab, var(--muted-foreground) 45%, transparent)";

interface Series { key: string; id: string | null; label: string }

/** Starts mid-ramp so the largest series is neither the darkest nor lightest mark. */
function stackColour(index: number): string {
  return seriesColour(index + 1);
}

function seriesFor(report: TrendsReport, grouping: Grouping): Series[] {
  const source = grouping === "groups"
    ? report.groups.map((group) => ({ id: group.groupId, label: group.name, cents: group.spendingCents }))
    : report.categories.map((category) => ({ id: category.categoryId, label: category.name, cents: category.spendingCents }));
  return source.filter((entry) => entry.cents > 0).slice(0, SHOWN_SERIES)
    .map((entry, index) => ({ key: `s${index}`, id: entry.id, label: entry.label }));
}

type Point = Record<string, number | string>;

function points(report: TrendsReport, grouping: Grouping, series: Series[]): Point[] {
  return report.months.map((month) => {
    const parts: Array<{ id: string | null; spendingCents: number }> = grouping === "groups"
      ? month.groups.map((group) => ({ id: group.groupId, spendingCents: group.spendingCents }))
      : month.categories.map((category) => ({ id: category.categoryId, spendingCents: category.spendingCents }));
    const point: Point = { month: month.month };
    let other = 0;
    for (const part of parts) {
      const shown = series.find((entry) => entry.id === part.id);
      if (shown) point[shown.key] = (Number(point[shown.key] ?? 0)) + part.spendingCents;
      else other += part.spendingCents;
    }
    point[OTHER] = other;
    return point;
  });
}

export function SpendingTrends({ report, grouping, onGrouping }: {
  report: TrendsReport; grouping: Grouping; onGrouping: (next: Grouping) => void;
}) {
  const series = seriesFor(report, grouping);
  const data = points(report, grouping, series);
  const hasOther = data.some((point) => point[OTHER] !== 0);
  const withYear = report.startMonth.slice(0, 4) !== report.endMonth.slice(0, 4);
  const config: ChartConfig = Object.fromEntries([
    ...series.map((entry, index) => [entry.key, { label: entry.label, color: stackColour(index) }]),
    ...(hasOther ? [[OTHER, { label: grouping === "groups" ? "Other groups" : "Other categories", color: OTHER_COLOUR }]] : []),
  ]);
  const keys = [...series.map((entry) => entry.key), ...(hasOther ? [OTHER] : [])];
  const legendSeries = [
    ...series.map((entry, index) => ({ label: entry.label, colour: stackColour(index) })),
    ...(hasOther ? [{ label: grouping === "groups" ? "Other groups" : "Other categories", colour: OTHER_COLOUR }] : []),
  ];
  const chart = (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <ToggleGroup aria-label="Stack by" value={[grouping]} onValueChange={(next) => {
          if (next[0] === "categories" || next[0] === "groups") onGrouping(next[0]);
        }}>
          <ToggleGroupItem value="categories" aria-pressed={grouping === "categories"}>Categories</ToggleGroupItem>
          <ToggleGroupItem value="groups" aria-pressed={grouping === "groups"}>Groups</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <ChartContainer config={config} className="aspect-auto h-72 w-full" role="img"
        aria-label={`Monthly spending, ${report.months.length} months, stacked by ${grouping === "groups" ? "group" : "category"}`}>
        <BarChart data={data} margin={{ top: 16, right: 4, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="month" tickFormatter={(month: string) => monthTick(month, withYear)} tickLine={false} axisLine={false} minTickGap={12} />
          <YAxis tickFormatter={(value: number) => fmtCompact(value)} tickLine={false} axisLine={false} width={56} />
          <ChartTooltip content={<ChartTooltipContent labelFormatter={(label) => monthLabel(String(label))}
            formatter={(value, name) => (
              <div className="flex w-full justify-between gap-4">
                <span className="text-muted-foreground">{config[String(name)]?.label ?? String(name)}</span>
                <span className="font-mono tabular-nums">{fmtCents(Number(value))}</span>
              </div>
            )} />} />
          {keys.map((key, index) => (
            <Bar key={key} dataKey={key} stackId="spending" fill={`var(--color-${key})`} stroke="var(--card)" strokeWidth={2}
              radius={index === keys.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />
          ))}
          <ReferenceLine y={report.averageCents} stroke="var(--card)" strokeWidth={4} />
          <ReferenceLine y={report.averageCents} stroke="var(--foreground)" strokeWidth={2} strokeDasharray="4 3" />
        </BarChart>
      </ChartContainer>
      <SeriesLegend items={[
        ...legendSeries.map((entry) => ({ label: entry.label, swatch: <BoxSwatch colour={entry.colour} /> })),
        { label: "Average", swatch: <LineSwatch colour="var(--foreground)" dash="4 3" /> },
      ]} />
    </div>
  );
  const stats = (
    <>
      <Stat label="Average monthly spending" caption={`Over ${report.monthCount} ${report.monthCount === 1 ? "month" : "months"}`}>
        {fmtCents(report.averageCents)}
      </Stat>
      <Stat label="Total spending">{fmtCents(report.totalCents)}</Stat>
    </>
  );
  const table = (
    <Table aria-label="Spending by month">
      <TableHeader>
        <TableRow>
          <TableHead>Month</TableHead>
          <TableHead className="text-right">Total</TableHead>
          <TableHead className="text-right">Compared to average</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {[...report.months].reverse().map((month) => (
          <TableRow key={month.month}>
            <TableCell>
              <span className="font-medium">{monthLabel(month.month)}</span>
              <span className="block text-xs text-muted-foreground">{formatPeriodRange(month.startDate, month.endDate)}</span>
            </TableCell>
            <TableCell className="text-right tabular-nums">{fmtCents(month.spendingCents)}</TableCell>
            <TableCell className="text-right tabular-nums text-muted-foreground">{fmtChange(month.changeFromAverageCents)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
      <TableFooter className="bg-transparent">
        <TableRow className="hover:bg-transparent">
          <TableCell className="font-medium">Average</TableCell>
          <TableCell className="text-right font-medium tabular-nums">{fmtCents(report.averageCents)}</TableCell>
          <TableCell />
        </TableRow>
      </TableFooter>
    </Table>
  );
  return <ReportLayout label="Spending Trends" chart={chart} stats={stats} table={table} />;
}
