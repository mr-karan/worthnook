import { monthContaining, monthWindow } from "../month.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { categories, transactions } from "../db/schema.ts";
import { periodFlows } from "../repos/overview.ts";
import { addDays, addMonths, todayInTimezone } from "../time.ts";
import { activityMetricPredicate } from "../transactions/activity_metrics.ts";
import { assertDateWindow, reportDate, monthField, registerContracts } from "./_fields.ts";
import { jsonError } from "../errors.ts";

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
      spendingCents: sql<number>`-sum(${transactions.planAmountCents})`,
      count: sql<number>`count(*)`,
    }).from(transactions).where(spending).groupBy(transactions.date).orderBy(asc(transactions.date)).all();
    const daily = new Map(dailyRows.map((row) => [row.date, row]));
    const categoriesRows = db.select({
      categoryId: transactions.categoryId,
      name: sql<string>`coalesce(${categories.name}, 'Uncategorised')`,
      spendingCents: sql<number>`-sum(${transactions.planAmountCents})`,
      count: sql<number>`count(*)`,
    }).from(transactions).leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(spending).groupBy(transactions.categoryId).having(sql`sum(${transactions.planAmountCents}) <> 0`)
      .orderBy(sql`-sum(${transactions.planAmountCents}) desc`, transactions.categoryId).all();
    const payeesRows = db.select({
      payeeName: transactions.payeeName,
      spendingCents: sql<number>`-sum(${transactions.planAmountCents})`,
      count: sql<number>`count(*)`,
    }).from(transactions).where(spending)
      .groupBy(transactions.payeeName).having(sql`sum(${transactions.planAmountCents}) <> 0`)
      .orderBy(sql`-sum(${transactions.planAmountCents}) desc`, transactions.payeeName).all();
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
    if (!Number.isInteger(months) || months < 1 || months > 24) return jsonError(c, 400, "invalid_period", "months must be an integer between 1 and 24");
    const db = c.get("db");
    const startDay = salaryDay(db);
    const endMonth = query.endMonth ?? monthContaining(todayInTimezone(c.get("config").timezone), startDay);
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

registerContracts("/api/v1/reports", {
  "GET /period": { summary: "Read period activity and breakdowns", query: reportPeriodQuery,
    description: "Returns authoritative income and spending figures plus daily, category and payee breakdowns. Spending is gross minus refunds; refunds are never income. The inclusive date window can span at most 731 days.",
    errors: { 400: { description: "Dates are invalid, reversed, or the inclusive window exceeds 731 days.", codes: ["invalid_period", "validation_failed"] } },
    responses: { 200: z.object({
    startDate: z.string(), endDate: z.string(), grossCents: z.number(), refundsCents: z.number(),
    spendingCents: z.number(), incomeCents: z.number(), netCents: z.number(),
    days: z.array(z.object({ date: z.string(), spendingCents: z.number(), count: z.number() })),
    categories: z.array(z.object({ categoryId: z.string().nullable(), name: z.string(), spendingCents: z.number(), count: z.number() })),
    payees: z.array(z.object({ payeeName: z.string().nullable(), spendingCents: z.number(), count: z.number() })),
  }) } },
  "GET /history": { summary: "Read monthly income and spending", query: reportHistoryQuery,
    description: "One row per household month, oldest first, ending at endMonth (default the current month): income, refunds and spending from the same periodFlows() as Overview. months is 1 to 24, default 6.",
    errors: { 400: { description: "months is not an integer from 1 to 24, or endMonth is malformed.", codes: ["invalid_period", "validation_failed"] } },
    responses: { 200: z.array(z.object({
    month: z.string(), startDate: z.string(), endDate: z.string(),
    incomeCents: z.number(), refundsCents: z.number(), spendingCents: z.number(),
  })) } },
});
