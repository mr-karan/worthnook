import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { categories, transactions } from "../db/schema.ts";
import { monthKeySql } from "../month.ts";
import { activityBucket, activityContributions } from "../transactions/activity_metrics.ts";
import { attachEditableFields } from "../transactions/editable.ts";
import { attachTransactionTags } from "../transactions/tags.ts";
import type { OverviewPeriod } from "./overview_period.ts";

function safe(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError("Activity total exceeds the safe integer range");
  return value === 0 ? 0 : value;
}

/** The one definition of a window's flows, shared by the hero and `/api/v1/reports/*`: add readers here, not new SQL.
 *  Spending is gross minus refunds and a refund is never income; an income-category outflow nets against `incomeCents`. */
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
    cents: sql<number>`coalesce(sum(${transactions.planAmountCents}), 0)`,
    unclassified: sql<number>`coalesce(sum(case when ${transactions.categoryId} is null
      and ${transactions.planAmountCents} > 0 then ${transactions.planAmountCents} else 0 end), 0)`,
  }).from(transactions).where(and(range, activityContributions)).groupBy(activityBucket).all();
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
  /** `spending` (gross minus refunds, positive while money left) or `income`. */
  kind: "spending" | "income";
  cents: number;
  count: number;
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
    cents: sql<number>`coalesce(sum(${transactions.planAmountCents}), 0)`,
  }).from(transactions).where(and(flowRange(startDate, endDate, filter), activityContributions,
    sql`${activityBucket} in ('gross', 'refunds', 'income')`))
    .groupBy(month, transactions.categoryId, activityBucket).all();
  const merged = new Map<string, MonthCategoryFlow>();
  for (const row of rows) {
    const kind = row.bucket === "income" ? "income" : "spending";
    const key = `${row.month}|${row.categoryId ?? ""}|${kind}`;
    const entry = merged.get(key) ?? { month: row.month, categoryId: row.categoryId, kind, cents: 0, count: 0 };
    entry.cents = safe(entry.cents + (kind === "spending" ? -row.cents : row.cents));
    entry.count += row.count;
    merged.set(key, entry);
  }
  return [...merged.values()];
}

/** Most negative gross contribution, latest first on a tie. A refund is never an outflow. */
export function largestOutflow(db: Db, startDate: string, endDate: string, filter: FlowFilter = {}) {
  return db.select({
    transactionId: transactions.id,
    date: transactions.date,
    payeeName: transactions.payeeName,
    categoryId: transactions.categoryId,
    amountCents: transactions.planAmountCents,
  }).from(transactions).where(and(flowRange(startDate, endDate, filter), activityContributions,
    sql`${activityBucket} = 'gross'`))
    .orderBy(transactions.planAmountCents, desc(transactions.date), desc(transactions.createdAt), transactions.id)
    .limit(1).get() ?? null;
}

/** Same contribution guard and bucket as household flows. */
export function periodFlowsByAccount(db: Db, startDate: string, endDate: string): Map<string, number> {
  const rows = db.select({
    accountId: transactions.accountId,
    bucket: activityBucket,
    cents: sql<number>`coalesce(sum(${transactions.planAmountCents}), 0)`,
  }).from(transactions).where(and(
    gte(transactions.date, startDate), lte(transactions.date, endDate), activityContributions,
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
    cents: sql<number>`-sum(${transactions.planAmountCents})`,
  }).from(transactions).leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(range, activityContributions, sql`${activityBucket} in ('gross', 'refunds')`))
    .groupBy(transactions.categoryId).having(sql`sum(${transactions.planAmountCents}) <> 0`)
    .orderBy(sql`-sum(${transactions.planAmountCents}) desc`, transactions.categoryId).limit(5).all()
    .map((row) => ({ ...row, cents: safe(row.cents) }));
  const recent = db.select().from(transactions).where(range)
    .orderBy(desc(transactions.date), desc(transactions.occurredAt), desc(transactions.createdAt), desc(transactions.id))
    .limit(5).all();
  return {
    flows,
    categories: ranked,
    otherCategoryCents: safe(flows.spendingCents - ranked.reduce((total, row) => safe(total + row.cents), 0)),
    recentActivity: attachEditableFields(db, attachTransactionTags(db, recent)),
  };
}

/** No percentage against a zero or negative baseline: an empty prior window is not proof of zero spending. */
export function computeOverviewComparison(db: Db, period: OverviewPeriod) {
  try {
    const { current, previous } = period.comparison;
    const now = periodFlows(db, current.startDate, current.endDate);
    const before = periodFlows(db, previous.startDate, previous.endDate);
    return {
      available: true as const,
      currentSpendingCents: now.flows.spendingCents,
      previousSpendingCents: before.flows.spendingCents,
      deltaCents: before.spendingContributionCount === 0 ? null : safe(now.flows.spendingCents - before.flows.spendingCents),
    };
  } catch (error) {
    if (error instanceof RangeError || (error instanceof Error && error.message.includes("integer overflow"))) {
      return { available: false as const, reason: "Amount exceeds the supported range." };
    }
    throw error;
  }
}
