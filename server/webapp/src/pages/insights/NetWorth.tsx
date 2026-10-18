import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";

import type { NetWorthReport } from "@/api/insights";
import { Figure } from "@/components/Figure";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BAR_DOWN, BAR_UP, CHART_COLOUR, DOT, LINE_HALO, LINE_WIDTH } from "@/lib/chartTheme";
import { fmtCents, fmtCentsSigned, fmtCompact } from "@/lib/money";
import { cn } from "@/lib/utils";
import { formatPeriodDate } from "../overview/periodDates";
import { LineSwatch } from "./LegendSwatch";
import { monthLabel, monthTick } from "./insightsFilters";
import { BoxSwatch, ChangeFigure, EYEBROW, fmtChange, ReportLayout, SeriesLegend, Stat } from "./reportParts";

// Assets wear money-in and debts money-out; debts also draw below the axis, so
// position and the legend name them without colour. The net line is thin ink.
const config = {
  assetsCents: { label: "Assets", color: CHART_COLOUR.in },
  debtsNegativeCents: { label: "Debts", color: CHART_COLOUR.out },
  netCents: { label: "Net worth", color: CHART_COLOUR.ink, icon: () => <LineSwatch colour={CHART_COLOUR.ink} /> },
} satisfies ChartConfig;
const LABELS = new Map<string, string>(Object.entries(config).map(([key, entry]) => [key, entry.label]));

export function NetWorth({ report }: { report: NetWorthReport }) {
  const withYear = report.startMonth.slice(0, 4) !== report.endMonth.slice(0, 4);
  const data = report.months.map((month) => ({ ...month, debtsNegativeCents: -month.debtsCents }));
  const first = report.months[0];
  const last = report.months.at(-1);
  const rangeChange = report.months.reduce((total, month) => total + month.changeCents, 0);
  const chart = (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <p className={EYEBROW}>Net worth</p>
        <Figure cents={report.netCents} className={cn("text-5xl", report.netCents < 0 && "text-money-out")} />
        <p className="text-sm text-muted-foreground">As of {formatPeriodDate(report.asOf)}</p>
      </div>
      <ChartContainer config={config} className="aspect-auto h-72 w-full" role="img"
        aria-label={`Assets, debts and net worth at each month end, ${report.months.length} months`}>
        <ComposedChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} stackOffset="sign" accessibilityLayer>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="month" tickFormatter={(month: string) => monthTick(month, withYear)} tickLine={false} axisLine={false} minTickGap={12} />
          <YAxis tickFormatter={(value: number) => fmtCompact(value)} tickLine={false} axisLine={false} width={56} />
          <ReferenceLine y={0} stroke={CHART_COLOUR.axis} />
          <ChartTooltip content={<ChartTooltipContent labelFormatter={(label) => monthLabel(String(label))}
            formatter={(value, name) => (
              <div className="flex w-full justify-between gap-4">
                <span className="text-muted-foreground">{LABELS.get(String(name)) ?? String(name)}</span>
                <span className="font-mono tabular-nums">{fmtCentsSigned(Number(value))}</span>
              </div>
            )} />} />
          <Bar dataKey="assetsCents" stackId="position" fill="var(--color-assetsCents)" radius={BAR_UP} isAnimationActive={false} />
          <Bar dataKey="debtsNegativeCents" stackId="position" fill="var(--color-debtsNegativeCents)" radius={BAR_DOWN} isAnimationActive={false} />
          <Line dataKey="netCents" type="linear" {...LINE_HALO} dot={false} activeDot={false}
            legendType="none" tooltipType="none" isAnimationActive={false} />
          <Line dataKey="netCents" type="linear" stroke="var(--color-netCents)" strokeWidth={LINE_WIDTH.primary} isAnimationActive={false}
            dot={{ ...DOT, fill: "var(--color-netCents)" }} />
        </ComposedChart>
      </ChartContainer>
      <SeriesLegend items={[
        { label: "Assets", swatch: <BoxSwatch colour={config.assetsCents.color} /> },
        { label: "Debts", swatch: <BoxSwatch colour={config.debtsNegativeCents.color} /> },
        { label: "Net worth", swatch: <LineSwatch colour={CHART_COLOUR.ink} /> },
      ]} />
    </div>
  );
  const stats = (
    <>
      <Stat label="Assets"><span className="text-money-in">{fmtCents(report.assetsCents)}</span></Stat>
      <Stat label="Debts"><span className={cn(report.debtsCents > 0 && "text-money-out")}>{fmtCents(report.debtsCents)}</span></Stat>
      {first && last ? (
        <Stat label="Change in range" caption={`${monthLabel(first.month)} to ${monthLabel(last.month)}`}>
          <ChangeFigure cents={rangeChange} />
        </Stat>
      ) : null}
    </>
  );
  const table = (
    <Table aria-label="Net worth by month">
      <TableHeader>
        <TableRow>
          <TableHead>Month</TableHead>
          <TableHead className="text-right">Assets</TableHead>
          <TableHead className="text-right">Debts</TableHead>
          <TableHead className="text-right">Net worth</TableHead>
          <TableHead className="text-right">Monthly change</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {[...report.months].reverse().map((month) => (
          <TableRow key={month.month}>
            <TableCell>
              <span className="font-medium">{monthLabel(month.month)}</span>
              <span className="block text-xs text-muted-foreground">As of {formatPeriodDate(month.asOf)}</span>
            </TableCell>
            <TableCell className="text-right tabular-nums">{fmtCents(month.assetsCents)}</TableCell>
            <TableCell className="text-right tabular-nums">{fmtCents(month.debtsCents)}</TableCell>
            <TableCell className={cn("text-right font-medium tabular-nums", month.netCents < 0 && "text-money-out")}>
              {fmtCentsSigned(month.netCents)}
            </TableCell>
            <TableCell className="text-right tabular-nums text-muted-foreground">{fmtChange(month.changeCents)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
  return <ReportLayout label="Net Worth" chart={chart} stats={stats} table={table} />;
}
