import { Link, useNavigate } from "react-router";
import { Bar, BarChart, Cell, XAxis, YAxis } from "recharts";

import { useCardCycles, type CardCycleReport, type StatementStatus } from "@/api/reports_card_cycles";
import { Panel } from "@/components/Panel";
import { ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { BAR_RADIUS, CHART_COLOUR, quiet } from "@/lib/chartTheme";
import { fmtCents, fmtCompact } from "@/lib/money";
import { formatRegisterDate } from "@/pages/transactions/filters";
import { activityEvidenceUrl } from "@/pages/overview/evidence";
import type { InsightsSectionProps } from "./types";
import { EvidenceTrigger } from "./EvidenceTrigger";

const chartConfig = {
  spendingCents: { label: "Spending", color: CHART_COLOUR.out },
} satisfies ChartConfig;

const DUE_SOON_DAYS = 7;

const PAST_CYCLE_FILL = quiet(CHART_COLOUR.out);

type CycleRow = CardCycleReport["cycles"][number];

function cycleAsOf(period: InsightsSectionProps["period"]): string {
  return period.endDate < period.today ? period.endDate : period.today;
}

function cycleEvidenceUrl(accountId: string, cycle: CycleRow, asOf: string): string {
  const end = cycle.current ? asOf : cycle.endDate;
  const params = new URLSearchParams(
    activityEvidenceUrl({ startDate: cycle.startDate, endDate: end }, "spending").split("?")[1],
  );
  params.set("accounts", accountId);
  return `/transactions?${params}`;
}

export function CardCycles({ period }: InsightsSectionProps) {
  const asOf = cycleAsOf(period);
  const query = useCardCycles(asOf);

  return (
    <Panel title="Card billing cycles">
      {query.isError ? (
        <ErrorState title="Could not load card billing cycles." message={query.error.message} onRetry={() => void query.refetch()} />
      ) : query.isLoading || !query.data ? (
        <Skeleton className="h-48 w-full" />
      ) : query.data.cards.length === 0 && query.data.unconfigured.length === 0 ? (
        <p className="text-sm text-muted-foreground">No open credit cards.</p>
      ) : (
        <div className="flex flex-col gap-6">
          {query.data.cards.length > 0 ? (
            <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
              {query.data.cards.map((card) => (
                <CardCycleChart key={card.accountId} card={card} asOf={query.data.asOf} costsSince={query.data.costsSince} />
              ))}
            </div>
          ) : null}
          {query.data.unconfigured.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {query.data.unconfigured.map((card) => card.name).join(", ")}{" "}
              {query.data.unconfigured.length === 1 ? "has" : "have"} no statement day.{" "}
              <Link to="/accounts" className="text-foreground underline underline-offset-4">
                Set it in Accounts
              </Link>
              .
            </p>
          ) : null}
        </div>
      )}
    </Panel>
  );
}

function CardCycleChart({ card, asOf, costsSince }: { card: CardCycleReport; asOf: string; costsSince: string }) {
  const navigate = useNavigate();
  const { lastStatement } = card;
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={`${card.name} statement cycles`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="truncate text-sm font-medium">{card.name}</h3>
        <span className="text-xs text-muted-foreground tabular-nums">
          This cycle {fmtCents(card.cycles[card.cycles.length - 1]?.spendingCents ?? 0)}
        </span>
      </div>
      <ChartContainer config={chartConfig} className="aspect-auto h-28 w-full">
        <BarChart data={card.cycles} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} accessibilityLayer>
          <XAxis
            dataKey="startDate"
            tickLine={false}
            axisLine={false}
            interval={0}
            tickFormatter={(value: string) => formatRegisterDate(value, { month: "short" })}
          />
          <YAxis width={48} tickLine={false} axisLine={false} tickCount={3} tickFormatter={(value: number) => fmtCompact(value)}
            />
          <ChartTooltip
            cursor={false}
            content={
              <ChartTooltipContent
                hideIndicator
                labelFormatter={(label) => {
                  const cycle = card.cycles.find((candidate) => candidate.startDate === label);
                  if (!cycle) return null;
                  return cycle.current
                    ? `${formatRegisterDate(cycle.startDate)} to ${formatRegisterDate(asOf)}, open cycle`
                    : `${formatRegisterDate(cycle.startDate)} to ${formatRegisterDate(cycle.endDate)}`;
                }}
                formatter={(value) => (
                  <span className="font-mono tabular-nums">
                    {typeof value === "number" && value < 0 ? `${fmtCents(-value)} net refund` : fmtCents(Number(value))}
                  </span>
                )}
              />
            }
          />
          <Bar
            dataKey="spendingCents"
            radius={BAR_RADIUS}
            className="cursor-pointer"
            onClick={(_, index) => {
              const cycle = card.cycles[index];
              if (cycle) void navigate(cycleEvidenceUrl(card.accountId, cycle, asOf));
            }}
          >
            {card.cycles.map((cycle) => (
              <Cell key={cycle.startDate} fill={cycle.current ? "var(--color-spendingCents)" : PAST_CYCLE_FILL} />
            ))}
          </Bar>
        </BarChart>
      </ChartContainer>
      <Collapsible className="rounded-lg border px-3 py-2">
        <EvidenceTrigger>Cycle activity</EvidenceTrigger>
        <CollapsibleContent>
          <ul className="mt-2 flex flex-col divide-y">
          {card.cycles.map((cycle) => {
            const end = cycle.current ? asOf : cycle.endDate;
            const dates = `${formatRegisterDate(cycle.startDate)} to ${formatRegisterDate(end)}`;
            return (
              <li key={cycle.startDate}>
                <Link
                  to={cycleEvidenceUrl(card.accountId, cycle, asOf)}
                  aria-label={`${card.name}, ${dates}, ${fmtCents(cycle.spendingCents)} spending. Open Activity.`}
                  className="flex items-baseline justify-between gap-3 py-2 text-sm hover:underline"
                >
                  <span>{dates}</span>
                  <strong className="tabular-nums">{fmtCents(cycle.spendingCents)}</strong>
                </Link>
              </li>
            );
          })}
          </ul>
        </CollapsibleContent>
      </Collapsible>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          Statement {formatRegisterDate(lastStatement.statementDate)}
          {lastStatement.dueDate ? `, due ${formatRegisterDate(lastStatement.dueDate)}` : null}
        </span>
        <StatusBadge status={lastStatement.status} />
        {card.costsYearToDateCents !== 0 ? (
          <span className="tabular-nums">
            Interest and fees since {formatRegisterDate(costsSince, { day: "numeric", month: "short", year: "numeric" })}:{" "}
            <strong className="text-money-out">{fmtCents(card.costsYearToDateCents)}</strong>
          </span>
        ) : null}
      </div>
    </section>
  );
}

function StatusBadge({ status }: { status: StatementStatus }) {
  switch (status.kind) {
    case "paid":
      return <Badge variant="soft-in">Paid</Badge>;
    case "due":
      return (
        <Badge variant={status.daysLeft <= DUE_SOON_DAYS ? "soft-warning" : "secondary"}>
          {status.daysLeft === 0 ? "Due today" : `Due in ${status.daysLeft} ${status.daysLeft === 1 ? "day" : "days"}`}
        </Badge>
      );
    case "overdue":
      return (
        <Badge variant="soft-out">
          Overdue {status.daysOverdue} {status.daysOverdue === 1 ? "day" : "days"}
        </Badge>
      );
    case "no_due_day":
      return (
        <Link to="/accounts" className="underline underline-offset-4">
          Set a due day
        </Link>
      );
  }
}
