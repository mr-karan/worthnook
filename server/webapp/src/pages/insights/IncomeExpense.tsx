import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";

import type { GridLine, IncomeExpenseReport } from "@/api/insights";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BAR_UP, CHART_COLOUR, DOT, LINE_HALO, LINE_WIDTH } from "@/lib/chartTheme";
import { fmtCents, fmtCentsSigned, fmtCompact } from "@/lib/money";
import { cn } from "@/lib/utils";
import { LineSwatch } from "./LegendSwatch";
import { monthLabel, monthTick } from "./insightsFilters";
import { BoxSwatch, ReportLayout, SeriesLegend, Stat } from "./reportParts";

const config = {
  incomeCents: { label: "Income", color: CHART_COLOUR.in },
  expenseCents: { label: "Expenses", color: CHART_COLOUR.out },
  netCents: { label: "Net income", color: CHART_COLOUR.ink, icon: () => <LineSwatch colour={CHART_COLOUR.ink} /> },
} satisfies ChartConfig;
const LABELS = new Map<string, string>(Object.entries(config).map(([key, entry]) => [key, entry.label]));

const STICKY = "sticky left-0 z-10 bg-background";

function Cells({ line, signed = false, className }: { line: GridLine; signed?: boolean; className?: string }) {
  const format = signed ? fmtCentsSigned : fmtCents;
  // A zero is a real figure, set quiet so the months with money read first; a
  // negative net income is not debt, so its minus sign carries it in ink.
  const tone = (cents: number) => cents === 0 ? "text-muted-foreground" : undefined;
  return (
    <>
      {line.cells.map((cents, index) => (
        <TableCell key={index} className={cn("text-right tabular-nums", tone(cents), className)}>{format(cents)}</TableCell>
      ))}
      <TableCell className={cn("border-l text-right tabular-nums", tone(line.averageCents), className)}>{format(line.averageCents)}</TableCell>
      <TableCell className={cn("text-right tabular-nums", tone(line.totalCents), className)}>{format(line.totalCents)}</TableCell>
    </>
  );
}

function SectionRow({ label, span }: { label: string; span: number }) {
  return (
    <TableRow className="border-b-0 hover:bg-transparent">
      <TableCell colSpan={span} className="pt-6 pb-1">
        <span className={cn(STICKY, "inline-block text-xs font-semibold tracking-[0.07em] text-muted-foreground uppercase")}>{label}</span>
      </TableCell>
    </TableRow>
  );
}

function TotalRow({ label, line, signed, strong }: { label: string; line: GridLine; signed?: boolean; strong?: boolean }) {
  return (
    <TableRow className={cn("hover:bg-transparent", strong && "[&>td]:border-t-2 [&>td]:border-t-foreground/70")}>
      <TableCell className={cn(STICKY, "font-semibold")}>{label}</TableCell>
      <Cells line={line} signed={signed} className="font-semibold" />
    </TableRow>
  );
}

function NameCell({ children, indent = false }: { children: ReactNode; indent?: boolean }) {
  return <TableCell className={cn(STICKY, "max-w-56 truncate", indent && "pl-9")}>{children}</TableCell>;
}

export function IncomeExpense({ report }: { report: IncomeExpenseReport }) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const withYear = report.startMonth.slice(0, 4) !== report.endMonth.slice(0, 4);
  const span = report.months.length + 3;
  const data = report.months.map((month, index) => ({
    month: month.month,
    incomeCents: report.income.totals.cells[index] ?? 0,
    expenseCents: report.expenses.totals.cells[index] ?? 0,
    netCents: report.netIncome.cells[index] ?? 0,
  }));
  const toggle = (key: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const plot = (
    <ChartContainer config={config} className="aspect-auto h-64 w-full" role="img"
      aria-label={`Income and expenses by month, ${report.months.length} months`}>
      <ComposedChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barGap={2} accessibilityLayer>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="month" tickFormatter={(month: string) => monthTick(month, withYear)} tickLine={false} axisLine={false} minTickGap={12} />
        <YAxis tickFormatter={(value: number) => fmtCompact(value)} tickLine={false} axisLine={false} width={56} />
        <ChartTooltip content={<ChartTooltipContent labelFormatter={(label) => monthLabel(String(label))}
          formatter={(value, name) => (
            <div className="flex w-full justify-between gap-4">
              <span className="text-muted-foreground">{LABELS.get(String(name)) ?? String(name)}</span>
              <span className="font-mono tabular-nums">{fmtCentsSigned(Number(value))}</span>
            </div>
          )} />} />
        <Bar dataKey="incomeCents" fill="var(--color-incomeCents)" radius={BAR_UP} isAnimationActive={false} />
        <Bar dataKey="expenseCents" fill="var(--color-expenseCents)" radius={BAR_UP} isAnimationActive={false} />
        <Line dataKey="netCents" type="linear" {...LINE_HALO} dot={false} activeDot={false}
          legendType="none" tooltipType="none" isAnimationActive={false} />
        <Line dataKey="netCents" type="linear" stroke="var(--color-netCents)" strokeWidth={LINE_WIDTH.primary} isAnimationActive={false}
          dot={{ ...DOT, fill: "var(--color-netCents)" }} />
      </ComposedChart>
    </ChartContainer>
  );
  const legend = (
    <SeriesLegend items={[
      { label: "Income", swatch: <BoxSwatch colour={config.incomeCents.color} /> },
      { label: "Expenses", swatch: <BoxSwatch colour={config.expenseCents.color} /> },
      { label: "Net income", swatch: <LineSwatch colour={CHART_COLOUR.ink} /> },
    ]} />
  );
  const stats = (
    <>
      <Stat label="Average income"><span className="text-money-in">{fmtCents(report.income.totals.averageCents)}</span></Stat>
      <Stat label="Average expenses">{fmtCents(report.expenses.totals.averageCents)}</Stat>
      <Stat label="Average net income">
        <span className={cn(report.netIncome.averageCents > 0 && "text-money-in")}>{fmtCentsSigned(report.netIncome.averageCents)}</span>
      </Stat>
    </>
  );
  const table = (
    <Table aria-label="Income and expenses by month and category">
      <TableHeader>
        <TableRow>
          <TableHead className={STICKY}>Category</TableHead>
          {report.months.map((month) => <TableHead key={month.month} className="text-right">{monthTick(month.month, withYear)}</TableHead>)}
          <TableHead className="border-l text-right">Average</TableHead>
          <TableHead className="text-right">Total</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <SectionRow label="Income" span={span} />
        {report.income.rows.map((row) => (
          <TableRow key={row.categoryId ?? "none"}>
            <NameCell>{row.name}</NameCell>
            <Cells line={row} />
          </TableRow>
        ))}
        <TotalRow label="Total income" line={report.income.totals} />
        <SectionRow label="Expenses" span={span} />
        {report.expenses.groups.flatMap((group) => {
          const key = group.groupId ?? "none";
          const open = !collapsed.has(key);
          return [
            <TableRow key={`g-${key}`} className="has-aria-expanded:bg-transparent hover:bg-muted/60">
              <TableCell className={STICKY}>
                <button type="button" onClick={() => toggle(key)} aria-expanded={open}
                  className="focus-ring -mx-1 flex items-center gap-1 rounded-sm px-1 font-semibold">
                  <ChevronRight className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden="true" />
                  {group.name}
                </button>
              </TableCell>
              <Cells line={group} className="font-semibold" />
            </TableRow>,
            ...(open ? group.categories.map((category) => (
              <TableRow key={`c-${key}-${category.categoryId ?? "none"}`}>
                <NameCell indent>{category.name}</NameCell>
                <Cells line={category} />
              </TableRow>
            )) : []),
          ];
        })}
        <TotalRow label="Total expenses" line={report.expenses.totals} />
        <TotalRow label="Net income" line={report.netIncome} signed strong />
      </TableBody>
    </Table>
  );
  const chart = <div className="flex flex-col gap-4">{plot}{legend}</div>;
  return <ReportLayout label="Income v Expense" chart={chart} stats={stats} table={table} />;
}
