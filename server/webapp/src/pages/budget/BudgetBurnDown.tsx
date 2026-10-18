import { Link, useNavigate } from "react-router";
import { Bar, BarChart, ReferenceLine, XAxis, YAxis, type BarShapeProps } from "recharts";

import type { BudgetCategoryPlan, BudgetPlan } from "@/api/budget";
import { ChartContainer, type ChartConfig } from "@/components/ui/chart";
import { BAR_RADIUS, CHART_COLOUR, REFERENCE_DASH, SEGMENT_GAP } from "@/lib/chartTheme";
import { fmtCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { activityEvidenceUrl } from "../overview/evidence";
import { BURN_DOWN_STATUS_LABEL, burnDownRows, elapsedShare, type BurnDownStatus } from "./burnDown";
import { PlanSection } from "./PlanSection";

const MAX_SHARE = 1.5;
const STATUS_COLOUR: Record<BurnDownStatus, string> = {
  "over-budget": CHART_COLOUR.over,
  "over-pace": CHART_COLOUR.behind,
  "on-pace": CHART_COLOUR.onTrack,
};
const STATUS_TEXT: Record<BurnDownStatus, string> = {
  "over-budget": "text-money-out",
  "over-pace": "text-warning",
  "on-pace": "text-muted-foreground",
};
const chartConfig = { share: { label: "Spent", color: CHART_COLOUR.onTrack } } satisfies ChartConfig;

export function BudgetBurnDown({ categories, period }: { categories: BudgetCategoryPlan[]; period: BudgetPlan["period"] }) {
  const navigate = useNavigate();
  const rows = burnDownRows(categories, period);
  if (rows.length === 0) return null;
  const elapsed = elapsedShare(period);
  // Cap the scale at 150% so one runaway envelope does not flatten the rest.
  const domainMax = Math.min(MAX_SHARE, Math.max(1, ...rows.map((row) => row.barShare)));
  const clipped = rows.some((row) => row.barShare > MAX_SHARE);
  const href = (categoryId: string) => activityEvidenceUrl(period, "spending", categoryId);
  const overBudget = rows.filter((row) => row.status === "over-budget").length;
  const overPace = rows.filter((row) => row.status === "over-pace").length;
  const summary = overBudget + overPace === 0
    ? `${rows.length === 1 ? "1 category" : `All ${rows.length} categories`} on pace`
    : [overBudget > 0 ? `${overBudget} over budget` : null, overPace > 0 ? `${overPace} ahead of pace` : null]
      .filter(Boolean).join(", ");
  return (
    <PlanSection title="Spending pace" summary={`${summary}.`} summarySlot="burn-down-summary">
          <p className="text-xs text-muted-foreground">
            Dashed line: {period.elapsedDays} of {period.totalDays} days gone.
            {domainMax > 1 ? " Solid line: full plan." : ""}
            {clipped ? " Bars stop at 150% of plan." : ""}
          </p>
          <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3 [--burn-down-row-height:5rem] sm:[--burn-down-row-height:3rem] md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <div className="flex flex-col">
              {rows.map((row) => (
                <Link
                  data-slot="burn-down-row"
                  key={row.categoryId}
                  to={href(row.categoryId)}
                  className="flex h-[var(--burn-down-row-height)] flex-col justify-center rounded-md px-2 text-sm hover:bg-accent"
                >
                  <span className="flex flex-col items-start sm:flex-row sm:items-baseline sm:justify-between sm:gap-2">
                    <span className="break-words sm:truncate">{row.name}</span>
                    <span className={cn("shrink-0 text-xs font-medium", STATUS_TEXT[row.status])}>
                      {BURN_DOWN_STATUS_LABEL[row.status]}
                    </span>
                  </span>
                  <span className="truncate text-xs text-muted-foreground tabular-nums">
                    {fmtCents(row.spendingCents)} of {fmtCents(row.assignedCents)}
                  </span>
                </Link>
              ))}
            </div>
            {/* Hidden: the bars repeat the amounts and status beside them. */}
            <ChartContainer
              config={chartConfig}
              aria-hidden="true"
              className="aspect-auto w-full"
              style={{ blockSize: `calc(${rows.length} * var(--burn-down-row-height))` }}
            >
              <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 4, bottom: 0, left: 0 }} barCategoryGap="30%" accessibilityLayer={false}>
                <XAxis type="number" domain={[0, domainMax]} allowDataOverflow hide />
                <YAxis type="category" dataKey="categoryId" hide />
                <Bar
                  dataKey="barShare"
                  isAnimationActive={false}
                  className="cursor-pointer"
                  background={{ fill: CHART_COLOUR.track, radius: BAR_RADIUS }}
                  shape={(props: BarShapeProps) => {
                    const row = rows[props.originalDataIndex];
                    // The track spans the whole axis, so its right edge is the cap.
                    const edge = props.background?.x == null
                      ? props.x + props.width
                      : props.background.x + props.background.width;
                    const cut = props.x + props.width > edge;
                    const width = cut ? edge - props.x : props.width;
                    return (
                      <g>
                        <rect
                          data-slot="burn-down-bar"
                          data-status={row?.status ?? ""}
                          data-cut={cut || undefined}
                          x={props.x} y={props.y} width={width} height={props.height}
                          rx={BAR_RADIUS} fill={row ? STATUS_COLOUR[row.status] : "var(--color-share)"}
                        />
                        {cut ? (
                          <path
                            d={`M${edge - 7},${props.y - 1} l-4,${props.height + 2} m8,-${props.height + 2} l-4,${props.height + 2}`}
                            {...SEGMENT_GAP} fill="none"
                          />
                        ) : null}
                      </g>
                    );
                  }}
                  onClick={(bar) => {
                    const row = rows[bar.originalDataIndex];
                    if (row) void navigate(href(row.categoryId));
                  }}
                />
                {domainMax > 1 ? <ReferenceLine x={1} stroke={CHART_COLOUR.axis} /> : null}
                <ReferenceLine x={elapsed} stroke={CHART_COLOUR.ink} strokeDasharray={REFERENCE_DASH} ifOverflow="extendDomain" />
              </BarChart>
            </ChartContainer>
          </div>
    </PlanSection>
  );
}
