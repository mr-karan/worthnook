import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { categories, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday, readSettings, salaryDay } from "../ledger/settings.ts";
import { monthContaining, monthWindow } from "../month.ts";
import { ageOfMoneyHistory, incomeExpense, resolveRange, spendingBreakdown, spendingTrends } from "../reports/insights.ts";
import { recurringReport } from "../reports/recurring.ts";
import type { FlowFilter } from "../repos/overview.ts";
import { periodFlows } from "../repos/overview.ts";
import { addDays, addMonths } from "../time.ts";
import { activityMetricPredicate } from "../transactions/activity_metrics.ts";
import { assertDateWindow, monthField, reportDate, ymdField } from "./_fields.ts";

const reportPeriodQuery = z.strictObject({ startDate: z.string(), endDate: z.string() });
const reportHistoryQuery = z.strictObject({ months: z.string().optional(), endMonth: monthField.optional() });

function dateRange(startDate: string, endDate: string): string[] {
  const result: string[] = [];
  for (let cursor = startDate; cursor <= endDate; cursor = addDays(cursor, 1)) {
    result.push(cursor);
  }
  return result;
}

export const reportsRouter = new Hono<AppEnv>();

/** Reads the same flows as the Overview hero (`repos/overview.ts`), so every breakdown re-sums to `spendingCents`, refunds included as negatives. */
reportsRouter.get("/period", (c) => {
  reportPeriodQuery.parse(c.req.query());
    const startDate = reportDate(c.req.query("startDate"), "startDate");
    const endDate = reportDate(c.req.query("endDate"), "endDate");
    assertDateWindow(startDate, endDate);
    const db = c.get("db");
    const { flows } = periodFlows(db, startDate, endDate);
    const spending = and(
      gte(transactions.date, startDate),
      lte(transactions.date, endDate),
      activityMetricPredicate("spending"),
    )!;
    const dailyRows = db.select({
      date: transactions.date,
      spendingCents: sql<number>`-sum(${transactions.amountCents})`,
      count: sql<number>`count(*)`,
    }).from(transactions).where(spending).groupBy(transactions.date).orderBy(asc(transactions.date)).all();
    const daily = new Map(dailyRows.map((row) => [row.date, row]));
    const categoriesRows = db.select({
      categoryId: transactions.categoryId,
      name: sql<string>`coalesce(${categories.name}, 'Uncategorised')`,
      spendingCents: sql<number>`-sum(${transactions.amountCents})`,
      count: sql<number>`count(*)`,
    }).from(transactions).leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(spending).groupBy(transactions.categoryId).having(sql`sum(${transactions.amountCents}) <> 0`)
      .orderBy(sql`-sum(${transactions.amountCents}) desc`, transactions.categoryId).all();
    const payeesRows = db.select({
      payeeName: transactions.payeeName,
      spendingCents: sql<number>`-sum(${transactions.amountCents})`,
      count: sql<number>`count(*)`,
    }).from(transactions).where(spending)
      .groupBy(transactions.payeeName).having(sql`sum(${transactions.amountCents}) <> 0`)
      .orderBy(sql`-sum(${transactions.amountCents}) desc`, transactions.payeeName).all();
    return c.json({
      startDate,
      endDate,
      grossCents: flows.grossCents,
      refundsCents: flows.refundsCents,
      spendingCents: flows.spendingCents,
      incomeCents: flows.incomeCents,
      netCents: flows.incomeCents - flows.spendingCents,
      days: dateRange(startDate, endDate).map((date) => {
        const row = daily.get(date);
        return { date, spendingCents: row?.spendingCents ?? 0, count: row?.count ?? 0 };
      }),
      categories: categoriesRows,
      payees: payeesRows,
    });
});

reportsRouter.get("/history", (c) => {
  const query = reportHistoryQuery.parse(c.req.query());
    const rawMonths = query.months;
    const months = rawMonths === undefined ? 6 : Number(rawMonths);
    if (!Number.isInteger(months) || months < 1 || months > 24) throw new DomainError("months must be an integer between 1 and 24", 400, "invalid_period");
    const db = c.get("db");
    const startDay = salaryDay(db);
    const endMonth = query.endMonth ?? monthContaining(householdToday(db), startDay);
    const rows = [];
    for (let offset = months - 1; offset >= 0; offset--) {
      const month = addMonths(endMonth, -offset);
      const { startDate, endDate } = monthWindow(month, startDay);
      const { flows } = periodFlows(db, startDate, endDate);
      rows.push({
        month,
        startDate,
        endDate,
        incomeCents: flows.incomeCents,
        refundsCents: flows.refundsCents,
        spendingCents: flows.spendingCents,
      });
    }
    return c.json(rows);
});

const MAX_FILTER_IDS = 500;
const rangeQuery = { startMonth: monthField.optional(), endMonth: monthField.optional() };
const flowQuery = z.strictObject({ ...rangeQuery, categoryId: z.string().optional(), accountId: z.string().optional() });

/** A repeated `?accountId=a&accountId=b` key. */
function ids(c: Context<AppEnv>, key: string): string[] | undefined {
  const values = c.req.queries(key);
  if (values === undefined || values.length === 0) return undefined;
  if (values.length > MAX_FILTER_IDS || values.some((value) => value === "" || value.length > 128)) {
    throw new DomainError(`${key} takes up to ${MAX_FILTER_IDS} non-empty ids`, 400, "validation_failed");
  }
  return [...new Set(values)];
}

function insightsContext(c: Context<AppEnv>, query: { startMonth?: string; endMonth?: string }) {
  const db = c.get("db");
  const today = householdToday(db);
  return { db, today, range: resolveRange(db, today, query.startMonth, query.endMonth) };
}

function flowFilter(c: Context<AppEnv>): FlowFilter {
  // Zod rejects unknown keys; repeated values are read here.
  flowQuery.parse(Object.fromEntries(Object.entries(c.req.queries()).map(([key, values]) => [key, values[0]])));
  return { accountIds: ids(c, "accountId"), categoryIds: ids(c, "categoryId") };
}

reportsRouter.get("/breakdown", (c) => {
  const filter = flowFilter(c);
  const { db, range } = insightsContext(c, c.req.query());
  return c.json(spendingBreakdown(db, range, filter));
});

reportsRouter.get("/trends", (c) => {
  const filter = flowFilter(c);
  const { db, range } = insightsContext(c, c.req.query());
  return c.json(spendingTrends(db, range, filter));
});

reportsRouter.get("/income-expense", (c) => {
  const filter = flowFilter(c);
  const { db, range } = insightsContext(c, c.req.query());
  return c.json(incomeExpense(db, range, filter));
});

reportsRouter.get("/age-of-money", (c) => {
  const { db, today, range } = insightsContext(c, z.strictObject(rangeQuery).parse(c.req.query()));
  return c.json(ageOfMoneyHistory(db, range, today));
});

/** Scheduled bills due in the next 30 days, monthly committed-vs-actual history and price or staleness flags. */
reportsRouter.get("/recurring", (c) => {
  const db = c.get("db");
  const query = z.strictObject({ asOf: ymdField.optional() }).parse(c.req.query());
  return c.json(recurringReport(db, query.asOf ?? householdToday(db), readSettings(db).timezone));
});
