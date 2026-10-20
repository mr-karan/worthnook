import { asc, eq, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { categories, categoryGroups, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { monthContaining, monthWindow } from "../month.ts";
import { ageOfMoneyAt } from "../repos/age_of_money.ts";
import {
  largestOutflow, periodFlows, periodFlowsByMonthAndCategory, type FlowFilter, type MonthCategoryFlow,
} from "../repos/overview.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { addMonths, dayDiff, monthsBetween } from "../time.ts";
import { netPosition, netPositionHistory } from "./net_position.ts";

// Every spending and income figure comes from `periodFlows()`; this file only arranges them.

export const MAX_RANGE_MONTHS = 120;

export interface MonthSpan { month: string; startDate: string; endDate: string }

export interface InsightsRange {
  startMonth: string;
  endMonth: string;
  startDate: string;
  endDate: string;
  monthCount: number;
  /** Future days of the current month included. */
  dayCount: number;
  months: MonthSpan[];
}

/** No start month means the first recorded row (All Dates), at most MAX_RANGE_MONTHS back. */
export function resolveRange(db: Db, today: string, startMonth?: string, endMonth?: string): InsightsRange {
  const startDay = salaryDay(db);
  const end = endMonth ?? monthContaining(today, startDay);
  let start = startMonth;
  if (start === undefined) {
    const first = db.select({ date: sql<string | null>`min(${transactions.date})` }).from(transactions).get()?.date ?? null;
    const firstMonth = first === null ? end : monthContaining(first, startDay);
    const earliest = addMonths(end, 1 - MAX_RANGE_MONTHS);
    start = firstMonth > end ? end : firstMonth < earliest ? earliest : firstMonth;
  }
  if (start > end) throw new DomainError("startMonth must be on or before endMonth", 400, "invalid_period");
  const monthCount = monthsBetween(start, end) + 1;
  if (monthCount > MAX_RANGE_MONTHS) {
    throw new DomainError(`The range must be at most ${MAX_RANGE_MONTHS} months`, 400, "invalid_period");
  }
  const months = Array.from({ length: monthCount }, (_, index) => monthWindow(addMonths(start, index), startDay));
  const startDate = months[0]!.startDate;
  const endDate = months.at(-1)!.endDate;
  return { startMonth: start, endMonth: end, startDate, endDate, monthCount, dayCount: dayDiff(endDate, startDate) + 1, months };
}

/** Half away from zero. */
function divideRounded(cents: number, divisor: number): number {
  const result = Math.sign(cents) * Math.round(Math.abs(cents) / divisor);
  return result === 0 ? 0 : result;
}

interface CategoryMeta {
  categoryId: string | null;
  name: string;
  groupId: string | null;
  groupName: string;
}

const UNCATEGORISED = "Uncategorised";

/** The final entry is rows with no category. */
function categoryCatalog(db: Db): CategoryMeta[] {
  const rows = db.select({
    categoryId: categories.id, name: categories.name, groupId: categoryGroups.id, groupName: categoryGroups.name,
  }).from(categories).innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
    .orderBy(asc(categoryGroups.sortOrder), asc(categoryGroups.name), asc(categories.sortOrder), asc(categories.name)).all();
  return [...rows, { categoryId: null, name: UNCATEGORISED, groupId: null, groupName: UNCATEGORISED }];
}

function metaFor(catalog: CategoryMeta[], categoryId: string | null): CategoryMeta {
  return catalog.find((entry) => entry.categoryId === categoryId)
    ?? { categoryId, name: UNCATEGORISED, groupId: null, groupName: UNCATEGORISED };
}

function sumBy<K>(rows: MonthCategoryFlow[], key: (row: MonthCategoryFlow) => K) {
  const totals = new Map<K, { cents: number; count: number }>();
  for (const row of rows) {
    const entry = totals.get(key(row)) ?? { cents: 0, count: 0 };
    entry.cents += row.cents;
    entry.count += row.count;
    totals.set(key(row), entry);
  }
  return totals;
}

function ranked<T extends { spendingCents: number; name: string }>(rows: T[]): T[] {
  return rows.sort((a, b) => b.spendingCents - a.spendingCents || a.name.localeCompare(b.name));
}

function share(cents: number, totalCents: number): number | null {
  return totalCents > 0 ? cents / totalCents : null;
}

function spendingRows(db: Db, range: InsightsRange, filter: FlowFilter) {
  const rows = periodFlowsByMonthAndCategory(db, range.startDate, range.endDate, salaryDay(db), filter);
  return { spending: rows.filter((row) => row.kind === "spending"), income: rows.filter((row) => row.kind === "income") };
}

function assertTotal(label: string, parts: number, total: number): void {
  if (parts !== total) throw new Error(`${label} split ${parts} does not re-sum to ${total}`);
}

function categorySpending(catalog: CategoryMeta[], rows: MonthCategoryFlow[]) {
  return ranked([...sumBy(rows, (row) => row.categoryId)].filter(([, entry]) => entry.cents !== 0 || entry.count > 0)
    .map(([categoryId, entry]) => {
      const meta = metaFor(catalog, categoryId);
      return { ...meta, spendingCents: entry.cents, transactionCount: entry.count };
    }));
}

function groupSpending(rows: Array<CategoryMeta & { spendingCents: number }>) {
  const groups = new Map<string | null, { groupId: string | null; name: string; spendingCents: number }>();
  for (const row of rows) {
    const entry = groups.get(row.groupId) ?? { groupId: row.groupId, name: row.groupName, spendingCents: 0 };
    entry.spendingCents += row.spendingCents;
    groups.set(row.groupId, entry);
  }
  return ranked([...groups.values()]);
}

export function spendingBreakdown(db: Db, range: InsightsRange, filter: FlowFilter) {
  const { flows } = periodFlows(db, range.startDate, range.endDate, filter);
  const catalog = categoryCatalog(db);
  const perCategory = categorySpending(catalog, spendingRows(db, range, filter).spending);
  assertTotal("breakdown", perCategory.reduce((total, row) => total + row.spendingCents, 0), flows.spendingCents);
  const total = flows.spendingCents;
  // Most Frequent counts rows, refunds included; ties go to the larger spender.
  const frequent = [...perCategory].sort((a, b) => b.transactionCount - a.transactionCount
    || b.spendingCents - a.spendingCents || a.name.localeCompare(b.name))[0];
  const outflow = largestOutflow(db, range.startDate, range.endDate, filter);
  return {
    ...rangeHeader(range),
    grossCents: flows.grossCents,
    refundsCents: flows.refundsCents,
    spendingCents: total,
    categories: perCategory.map((row) => ({ ...row, share: share(row.spendingCents, total) })),
    groups: groupSpending(perCategory).map((row) => ({ ...row, share: share(row.spendingCents, total) })),
    stats: {
      averageMonthlyCents: divideRounded(total, range.monthCount),
      averageDailyCents: divideRounded(total, range.dayCount),
      mostFrequentCategory: frequent
        ? { categoryId: frequent.categoryId, name: frequent.name, transactionCount: frequent.transactionCount }
        : null,
      largestOutflow: outflow ? { ...outflow, categoryName: metaFor(catalog, outflow.categoryId).name } : null,
    },
  };
}

export function spendingTrends(db: Db, range: InsightsRange, filter: FlowFilter) {
  const catalog = categoryCatalog(db);
  const { spending } = spendingRows(db, range, filter);
  const perCategory = categorySpending(catalog, spending);
  const months = range.months.map((span) => ({ span, cents: periodFlows(db, span.startDate, span.endDate, filter).flows.spendingCents }));
  const totalCents = months.reduce((total, month) => total + month.cents, 0);
  const averageCents = divideRounded(totalCents, range.monthCount);
  const groupOf = new Map(perCategory.map((row) => [row.categoryId, row.groupId]));
  return {
    ...rangeHeader(range),
    totalCents,
    averageCents,
    categories: perCategory.map(({ transactionCount: _count, ...row }) => row),
    groups: groupSpending(perCategory),
    months: months.map(({ span, cents }) => {
      const inMonth = spending.filter((row) => row.month === span.month);
      assertTotal(`trends ${span.month}`, inMonth.reduce((total, row) => total + row.cents, 0), cents);
      return {
        ...span,
        spendingCents: cents,
        changeFromAverageCents: cents - averageCents,
        categories: [...sumBy(inMonth, (row) => row.categoryId)].map(([categoryId, entry]) => ({ categoryId, spendingCents: entry.cents })),
        groups: [...sumBy(inMonth, (row) => groupOf.get(row.categoryId) ?? null)].map(([groupId, entry]) => ({ groupId, spendingCents: entry.cents })),
      };
    }),
  };
}

interface GridLine { cells: number[]; averageCents: number; totalCents: number }

function gridLine(range: InsightsRange, rows: MonthCategoryFlow[]): GridLine {
  const cells = range.months.map((span) => rows.filter((row) => row.month === span.month).reduce((total, row) => total + row.cents, 0));
  const totalCents = cells.reduce((total, cents) => total + cents, 0);
  return { cells, averageCents: divideRounded(totalCents, range.monthCount), totalCents };
}

function lineFromCells(range: InsightsRange, cells: number[]): GridLine {
  const totalCents = cells.reduce((total, cents) => total + cents, 0);
  return { cells, averageCents: divideRounded(totalCents, range.monthCount), totalCents };
}

export function incomeExpense(db: Db, range: InsightsRange, filter: FlowFilter) {
  const catalog = categoryCatalog(db);
  const { spending, income } = spendingRows(db, range, filter);
  const present = (rows: MonthCategoryFlow[]) => catalog.filter((meta) =>
    rows.some((row) => row.categoryId === meta.categoryId && (row.cents !== 0 || row.count > 0)));
  const incomeRows = present(income).map((meta) => ({
    categoryId: meta.categoryId, name: meta.name, groupId: meta.groupId, groupName: meta.groupName,
    ...gridLine(range, income.filter((row) => row.categoryId === meta.categoryId)),
  }));
  const groups: Array<{ groupId: string | null; name: string; categories: Array<{ categoryId: string | null; name: string } & GridLine> } & GridLine> = [];
  for (const meta of present(spending)) {
    let group = groups.find((entry) => entry.groupId === meta.groupId);
    if (!group) {
      group = { groupId: meta.groupId, name: meta.groupName, categories: [], cells: [], averageCents: 0, totalCents: 0 };
      groups.push(group);
    }
    group.categories.push({ categoryId: meta.categoryId, name: meta.name,
      ...gridLine(range, spending.filter((row) => row.categoryId === meta.categoryId)) });
  }
  for (const group of groups) {
    Object.assign(group, lineFromCells(range, range.months.map((_, index) =>
      group.categories.reduce((total, category) => total + (category.cells[index] ?? 0), 0))));
  }
  const flows = range.months.map((span) => periodFlows(db, span.startDate, span.endDate, filter).flows);
  const incomeTotals = lineFromCells(range, flows.map((month) => month.incomeCents));
  const expenseTotals = lineFromCells(range, flows.map((month) => month.spendingCents));
  assertTotal("income", incomeRows.reduce((total, row) => total + row.totalCents, 0), incomeTotals.totalCents);
  assertTotal("expenses", groups.reduce((total, group) => total + group.totalCents, 0), expenseTotals.totalCents);
  return {
    ...rangeHeader(range),
    months: range.months,
    income: { rows: incomeRows, totals: incomeTotals },
    expenses: { groups, totals: expenseTotals },
    netIncome: lineFromCells(range, flows.map((month) => month.incomeCents - month.spendingCents)),
  };
}

export function netWorth(db: Db, range: InsightsRange, today: string, accountIds?: readonly string[]) {
  return {
    ...rangeHeader(range),
    asOf: today,
    ...netPosition(db, today, accountIds),
    months: netPositionHistory(db, range.monthCount, range.endMonth, today, accountIds),
  };
}

/** The current month reads as of today; a month that has not started has no value. */
export function ageOfMoneyHistory(db: Db, range: InsightsRange, today: string) {
  const asOfs = range.months.filter((span) => span.startDate <= today).map((span) => (span.endDate < today ? span.endDate : today));
  const days = ageOfMoneyAt(db, [today, ...asOfs]);
  return {
    ...rangeHeader(range),
    asOf: today,
    days: days.get(today) ?? null,
    months: range.months.map((span) => {
      if (span.startDate > today) return { month: span.month, asOf: span.endDate, days: null };
      const asOf = span.endDate < today ? span.endDate : today;
      return { month: span.month, asOf, days: days.get(asOf) ?? null };
    }),
  };
}

function rangeHeader(range: InsightsRange) {
  const { months: _months, ...header } = range;
  return header;
}
