import { CartesianGrid, Line, LineChart, ReferenceDot, XAxis, YAxis } from "recharts";

import { useSpendingPace, type PaceResponse } from "@/api/reports_pace";
import { Panel } from "@/components/Panel";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { CHART_COLOUR, HIGHLIGHT_DOT, LINE_WIDTH, POINT_LABEL, quiet, REFERENCE_DASH } from "@/lib/chartTheme";
import { fmtCents } from "@/lib/money";
import { LineSwatch } from "@/pages/insights/LegendSwatch";
import { hasPaceData, paceAxis, paceDate, paceDayTicks } from "./paceChart";

const SERIES = {
  currentCents: { label: "This period", color: CHART_COLOUR.out },
  previousCents: { label: "Previous period", color: quiet(CHART_COLOUR.out) },
  medianCents: { label: "Usual (median of last 6 periods)", color: CHART_COLOUR.ink },
} satisfies ChartConfig;

function PaceLegend() {
  return (
    <ul aria-label="Spending pace series" className="flex flex-wrap gap-x-4 gap-y-2 text-xs">
      {Object.entries(SERIES).map(([key, series]) => (
        <li key={key} className="flex items-center gap-2">
          <LineSwatch colour={series.color} dash={key === "medianCents" ? REFERENCE_DASH : undefined} />
          {series.label}
        </li>
      ))}
    </ul>
  );
}

function seriesLabel(name: unknown): string {
  return Object.entries(SERIES).find(([key]) => key === name)?.[1].label ?? String(name);
}

function paceCaption({ latest }: Pick<PaceResponse, "latest">): string {
  const lead = `Day ${latest.day}: ${fmtCents(latest.spentCents, { wholeUnits: true })} spent`;
  if (latest.deltaCents === null) return `${lead}. Not enough history for a usual pace.`;
  if (latest.deltaCents === 0) return `${lead}, same as usual.`;
  return `${lead}, ${fmtCents(Math.abs(latest.deltaCents), { wholeUnits: true })} ${latest.deltaCents > 0 ? "above" : "below"} usual.`;
}

export function SpendingPace({ asOf }: { asOf: string | undefined }) {
  const query = useSpendingPace(asOf);
  const report = query.data;
  const hasData = report && hasPaceData(report.days);
  return (
    <Panel data-slot="overview-pace" title="Spending pace" right={hasData ? <PaceLegend /> : null}
      className="[&_[data-slot=card-header]]:flex [&_[data-slot=card-header]]:flex-wrap [&_[data-slot=card-header]]:justify-between [&_[data-slot=card-header]]:gap-3">
      {query.isLoading ? <Skeleton className="h-56 w-full" />
        : report ? hasData ? <PaceChart report={report} /> : (
          <Empty className="min-h-56">
            <EmptyHeader>
              <EmptyTitle>No spending in this period</EmptyTitle>
              {report.latest.usualCents === null ? <EmptyDescription>Not enough history for a usual pace.</EmptyDescription> : null}
            </EmptyHeader>
          </Empty>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            Could not load spending pace{query.error ? `: ${query.error.message}` : "."}
          </p>
        )}
    </Panel>
  );
}

function PaceChart({ report }: { report: PaceResponse }) {
  const axis = paceAxis(report.days);
  const latest = report.days.find((day) => day.day === report.latest.day);
  const lastDay = report.days[report.days.length - 1]?.day ?? 1;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-sm tabular-nums">{paceCaption(report)}</p>
      <ChartContainer config={SERIES} className="aspect-auto h-56 w-full min-w-0">
        <LineChart data={report.days} margin={{ top: 16, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="day" type="number" domain={[1, lastDay]} ticks={paceDayTicks(lastDay)}
            tickLine={false} axisLine={false} interval={0} />
          <YAxis domain={axis.domain} ticks={axis.ticks} tickFormatter={axis.format}
            tickLine={false} axisLine={false} width={Math.max(56, ...axis.ticks.map((tick) => axis.format(tick).length * 7 + 12))} />
          <ChartTooltip content={<ChartTooltipContent
            labelFormatter={(_, payload) => {
              const date = payload[0]?.payload?.date;
              return typeof date === "string" ? paceDate(date) : null;
            }}
            formatter={(value, name) => (
              <span className="flex w-full justify-between gap-3">
                <span className="text-muted-foreground">{seriesLabel(name)}</span>
                <span className="font-medium tabular-nums">{typeof value === "number" ? fmtCents(value, { wholeUnits: true }) : ""}</span>
              </span>
            )}
          />} />
          <Line dataKey="medianCents" stroke="var(--color-medianCents)" strokeWidth={LINE_WIDTH.secondary} strokeDasharray={REFERENCE_DASH} dot={false} isAnimationActive={false} />
          <Line dataKey="previousCents" stroke="var(--color-previousCents)" strokeWidth={LINE_WIDTH.secondary} dot={false} isAnimationActive={false} />
          <Line dataKey="currentCents" stroke="var(--color-currentCents)" strokeWidth={LINE_WIDTH.primary} dot={false} isAnimationActive={false} />
          {latest?.currentCents !== null && latest?.currentCents !== undefined ? (
            <ReferenceDot x={latest.day} y={latest.currentCents} {...HIGHLIGHT_DOT} fill={CHART_COLOUR.out}
              label={{ value: latest.date === report.period.today ? "Today" : paceDate(latest.date), position: "top", ...POINT_LABEL }} />
          ) : null}
        </LineChart>
      </ChartContainer>
    </div>
  );
}
