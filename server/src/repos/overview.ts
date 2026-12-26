import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { categories, transactions } from "../db/schema.ts";
import { monthKeySql } from "../month.ts";
import { activityBucket } from "../transactions/activity_metrics.ts";
import type { OverviewPeriod } from "./overview_period.ts";

function safe(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError("Activity total exceeds the safe integer range");
  return value === 0 ? 0 : value;
}

// periodFlows() is the one definition of window flows: spending is gross minus refunds, and a refund is never income.
/** Narrows a window to some accounts or categories. Omitted means all. */
export interface FlowFilter {
  accountIds?: readonly string[];
  categoryIds?: readonly string[];
}

function flowRange(startDate: string, endDate: string, filter: FlowFilter) {
  return and(gte(transactions.date, startDate), lte(transactions.date, endDate),
    filter.accountIds ? inArray(transactions.accountId, [...filter.accountIds]) : undefined,
    filter.categoryIds ? inArray(transactions.categoryId, [...filter.categoryIds]) : undefined);
}

export function periodFlows(db: Db, startDate: string, endDate: string, filter: FlowFilter = {}) {
  const range = flowRange(startDate, endDate, filter);
  const buckets = db.select({
    bucket: activityBucket,
    count: sql<number>`count(*)`,
    cents: sql<number>`coalesce(sum(${transactions.amountCents}), 0)`,
    unclassified: sql<number>`coalesce(sum(case when ${transactions.categoryId} is null
      and ${transactions.amountCents} > 0 then ${transactions.amountCents} else 0 end), 0)`,
  }).from(transactions).where(range).groupBy(activityBucket).all();
  const amount = (bucket: string) => safe(buckets.find((row) => row.bucket === bucket)?.cents ?? 0);
  const grossCents = safe(-amount("gross"));
  const refundsCents = amount("refunds");
  const spendingCents = safe(grossCents - refundsCents);
  return {
    spendingContributionCount: buckets.filter((row) => row.bucket === "gross" || row.bucket === "refunds")
      .reduce((total, row) => total + row.count, 0),
    flows: {
      grossCents, refundsCents, spendingCents,
      incomeCents: amount("income"),
      investingCents: safe(-amount("investing")),
      unclassifiedInflowCents: safe(buckets.find((row) => row.bucket === "income")?.unclassified ?? 0),
      transfersCents: safe(-amount("transfers")),
      repaymentsCents: safe(-amount("repayments")),
    },
  };
}

/** One flow bucket of one category in one household month. */
export interface MonthCategoryFlow {
  month: string;
  categoryId: string | null;
  kind: "spending" | "income" | "investing";
  cents: number;
  count: number;
  refundsCents: number;
}

/** `periodFlows()` split by month and category: the rows re-sum to the window's `spendingCents` and `incomeCents`. */
export function periodFlowsByMonthAndCategory(db: Db, startDate: string, endDate: string, startDay: number,
  filter: FlowFilter = {}): MonthCategoryFlow[] {
  const month = monthKeySql(transactions.date, startDay);
  const rows = db.select({
    month,
    categoryId: transactions.categoryId,
    bucket: activityBucket,
    count: sql<number>`count(*)`,
    cents: sql<number>`coalesce(sum(${transactions.amountCents}), 0)`,
  }).from(transactions).where(and(flowRange(startDate, endDate, filter),
    sql`${activityBucket} in ('gross', 'refunds', 'income', 'investing')`))
    .groupBy(month, transactions.categoryId, activityBucket).all();
  const merged = new Map<string, MonthCategoryFlow>();
  for (const row of rows) {
    safe(row.cents);
    const kind = row.bucket === "income" || row.bucket === "investing" ? row.bucket : "spending";
    const key = `${row.month}|${row.categoryId ?? ""}|${kind}`;
    const entry = merged.get(key) ?? { month: row.month, categoryId: row.categoryId, kind, cents: 0, count: 0, refundsCents: 0 };
    if (row.bucket === "refunds") entry.refundsCents = safe(row.cents);
    entry.cents = safe(entry.cents + (kind === "income" ? row.cents : -row.cents));
    entry.count += row.count;
    merged.set(key, entry);
  }
  return [...merged.values()];
}

export function monthlyTotals(rows: readonly MonthCategoryFlow[]) {
  const empty = { spendingCents: 0, incomeCents: 0, investingCents: 0, refundsCents: 0 };
  const totals = new Map<string, typeof empty>();
  for (const row of rows) {
    const total = totals.get(row.month) ?? { ...empty };
    if (row.kind === "income") total.incomeCents = safe(total.incomeCents + row.cents);
    else if (row.kind === "investing") total.investingCents = safe(total.investingCents + row.cents);
    else {
      total.spendingCents = safe(total.spendingCents + row.cents);
      total.refundsCents = safe(total.refundsCents + row.refundsCents);
      safe(total.spendingCents + total.refundsCents);
    }
    totals.set(row.month, total);
  }
  return (month: string) => totals.get(month) ?? { ...empty };
}

/** Most negative gross contribution, latest first on a tie. A refund is never an outflow. */
export function largestOutflow(db: Db, startDate: string, endDate: string, filter: FlowFilter = {}) {
  return db.select({
    transactionId: transactions.id,
    date: transactions.date,
    payeeName: transactions.payeeName,
    categoryId: transactions.categoryId,
    amountCents: transactions.amountCents,
  }).from(transactions).where(and(flowRange(startDate, endDate, filter),
    sql`${activityBucket} = 'gross'`))
    .orderBy(transactions.amountCents, desc(transactions.date), desc(transactions.createdAt), transactions.id)
    .limit(1).get() ?? null;
}

/** Same contribution guard and bucket as household flows. */
export function periodFlowsByAccount(db: Db, startDate: string, endDate: string): Map<string, number> {
  const rows = db.select({
    accountId: transactions.accountId,
    bucket: activityBucket,
    cents: sql<number>`coalesce(sum(${transactions.amountCents}), 0)`,
  }).from(transactions).where(and(
    gte(transactions.date, startDate), lte(transactions.date, endDate),
  )).groupBy(transactions.accountId, activityBucket).all();
  const spending = new Map<string, number>();
  for (const row of rows) {
    if (row.bucket !== "gross" && row.bucket !== "refunds") continue;
    spending.set(row.accountId, safe((spending.get(row.accountId) ?? 0) - row.cents));
  }
  return spending;
}

/** Actuals only: no budget, valuation or forecast service can block the ledger answering. */
export function computeOverview(db: Db, startDate: string, endDate: string) {
  const range = and(gte(transactions.date, startDate), lte(transactions.date, endDate));
  const { flows } = periodFlows(db, startDate, endDate);
  const ranked = db.select({
    categoryId: transactions.categoryId,
    name: sql<string>`coalesce(${categories.name}, 'Uncategorised')`,
    cents: sql<number>`-sum(${transactions.amountCents})`,
  }).from(transactions).leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(range, sql`${activityBucket} in ('gross', 'refunds')`))
    .groupBy(transactions.categoryId).having(sql`sum(${transactions.amountCents}) <> 0`)
    .orderBy(sql`-sum(${transactions.amountCents}) desc`, transactions.categoryId).limit(5).all()
    .map((row) => ({ ...row, cents: safe(row.cents) }));
  const recent = db.select().from(transactions).where(range)
    .orderBy(desc(transactions.date), desc(transactions.occurredAt), desc(transactions.createdAt), desc(transactions.id))
    .limit(5).all();
  return {
    flows,
    categories: ranked,
    otherCategoryCents: safe(flows.spendingCents - ranked.reduce((total, row) => safe(total + row.cents), 0)),
    recentActivity: recent,
  };
}

/** No percentage against a zero or negative baseline: an empty prior window is not proof of zero spending. */
export function computeOverviewComparison(db: Db, period: OverviewPeriod, actuals?: ReturnType<typeof periodFlows>["flows"]) {
  try {
    const { current, previous } = period.comparison;
    const now = actuals && current.startDate === period.startDate && current.endDate === period.endDate
      ? actuals : periodFlows(db, current.startDate, current.endDate).flows;
    const before = periodFlows(db, previous.startDate, previous.endDate);
    return {
      available: true as const,
      currentSpendingCents: now.spendingCents,
      previousSpendingCents: before.flows.spendingCents,
      deltaCents: before.spendingContributionCount === 0 ? null : safe(now.spendingCents - before.flows.spendingCents),
    };
  } catch (error) {
    if (error instanceof RangeError || (error instanceof Error && error.message.includes("integer overflow"))) {
      return { available: false as const, reason: "Amount exceeds the supported range." };
    }
    throw error;
  }
}
