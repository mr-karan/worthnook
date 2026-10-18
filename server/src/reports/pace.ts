import { and, gte, lte, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { transactions } from "../db/schema.ts";
import { overviewPeriod, type OverviewPeriod } from "../repos/overview_period.ts";
import { addDays, dayDiff } from "../time.ts";
import { activityMetricPredicate } from "../transactions/activity_metrics.ts";

const HISTORY_PERIODS = 6;

interface Window { startDate: string; endDate: string }

export interface PaceDay {
  day: number;
  date: string;
  currentCents: number | null;
  previousCents: number | null;
  medianCents: number | null;
}

function safe(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError("Pace total exceeds the safe integer range");
  return value === 0 ? 0 : value;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  // Minor units stay integers; an even count rounds the midpoint.
  return sorted.length % 2 === 1 ? sorted[middle] ?? null
    : Math.round(((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2);
}

/** Null past the window's own end, so a shorter period is never padded with a flat line. */
function cumulative(daily: Map<string, number>, window: Window, length: number): Array<number | null> {
  const result: Array<number | null> = [];
  let running = 0;
  for (let index = 0; index < length; index++) {
    const date = addDays(window.startDate, index);
    if (date > window.endDate) { result.push(null); continue; }
    running = safe(running + (daily.get(date) ?? 0));
    result.push(running);
  }
  return result;
}

/** Daily sums use `periodFlows()`'s predicate, so the line ends on the hero figure. A period with no spending rows is missing evidence, not zero, and is left out. */
export function computePace(db: Db, period: OverviewPeriod) {
  const length = dayDiff(period.cycleEnd, period.startDate) + 1;
  const history: Window[] = [];
  for (let asOf = period.previousAsOf; history.length < HISTORY_PERIODS;) {
    const earlier = overviewPeriod(asOf, period.today, period.kind, period.salaryDay);
    history.push({ startDate: earlier.startDate, endDate: earlier.cycleEnd });
    asOf = earlier.previousAsOf;
  }
  const oldest = history[history.length - 1]?.startDate ?? period.startDate;
  const rows = db.select({
    date: transactions.date,
    spendingCents: sql<number>`-sum(${transactions.planAmountCents})`,
  }).from(transactions)
    .where(and(gte(transactions.date, oldest), lte(transactions.date, period.endDate), activityMetricPredicate("spending")))
    .groupBy(transactions.date).all();
  const daily = new Map(rows.map((row) => [row.date, safe(row.spendingCents)]));
  const hasEvidence = (window: Window) => rows.some((row) => row.date >= window.startDate && row.date <= window.endDate);

  const current = cumulative(daily, { startDate: period.startDate, endDate: period.endDate }, length);
  const evidenced = history.filter(hasEvidence).map((window) => cumulative(daily, window, length));
  const previousWindow = history[0];
  const previous = previousWindow && hasEvidence(previousWindow) ? cumulative(daily, previousWindow, length) : null;
  const days: PaceDay[] = current.map((currentCents, index) => ({
    day: index + 1,
    date: addDays(period.startDate, index),
    currentCents,
    previousCents: previous?.[index] ?? null,
    medianCents: median(evidenced.flatMap((series) => series[index] ?? [])),
  }));
  const latestDay = dayDiff(period.endDate, period.startDate) + 1;
  const latest = days[latestDay - 1];
  const spentCents = latest?.currentCents ?? 0;
  const usualCents = latest?.medianCents ?? null;
  return {
    days,
    previous: previous && previousWindow ? previousWindow : null,
    medianPeriodCount: evidenced.length,
    latest: {
      day: latestDay,
      spentCents,
      usualCents,
      deltaCents: usualCents === null ? null : safe(spentCents - usualCents),
    },
  };
}
