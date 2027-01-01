import { and, asc, eq, gte, isNull, lte, or, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";

import type { Db } from "../db/index.ts";
import type { MonthReview } from "../report_types.ts";
import { forecast, goals, spendingRoom } from "../reports/outlook.ts";
import type { AppEnv } from "../app.ts";
import { budgets, categories, categoryTargets, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday, readSettings, salaryDay } from "../ledger/settings.ts";
import { monthContaining, monthWindow } from "../month.ts";
import { ageOfMoneyHistory, incomeExpense, resolveRange, spendingBreakdown, spendingTrends } from "../reports/insights.ts";
import { recurringReport } from "../reports/recurring.ts";
import { monthlyTotals, periodFlows, periodFlowsByMonthAndCategory } from "../repos/overview.ts";
import { addDays, addMonths, dayDiff } from "../time.ts";
import { activityMetricPredicate } from "../transactions/activity_metrics.ts";
import { spendingPlaces } from "../transactions/places.ts";
import { assertDateWindow, list, monthField, reportDate, ymdField } from "./_fields.ts";
import { operation } from "./operation.ts";

const reportPeriodQuery = z.strictObject({ startDate: z.string(), endDate: z.string() });
const reportHistoryQuery = z.strictObject({ months: z.string().optional(), endMonth: monthField.optional() });

function dateRange(startDate: string, endDate: string): string[] {
  return Array.from({ length: dayDiff(endDate, startDate) + 1 }, (_, i) => addDays(startDate, i));
}

export const reportsRouter = new Hono<AppEnv>();

/** Reads the same flows as the Overview hero (`repos/overview.ts`), so every breakdown re-sums to `spendingCents`, refunds included as negatives. */
operation(reportsRouter, "GET", "/period", "period_report",
  "Get daily spending and category and payee totals for an inclusive date range.", reportPeriodQuery, (c, input) => {
  const startDate = reportDate(input.startDate, "startDate");
  const endDate = reportDate(input.endDate, "endDate");
  assertDateWindow(startDate, endDate);
  return c.json(periodReport(c.get("db"), startDate, endDate));
});

function periodReport(db: Db, startDate: string, endDate: string) {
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
  return {
    startDate,
    endDate,
    grossCents: flows.grossCents,
    refundsCents: flows.refundsCents,
    spendingCents: flows.spendingCents,
    incomeCents: flows.incomeCents,
    investingCents: flows.investingCents,
    netCents: flows.incomeCents - flows.spendingCents,
    days: dateRange(startDate, endDate).map((date) => {
      const row = daily.get(date);
      return { date, spendingCents: row?.spendingCents ?? 0, count: row?.count ?? 0 };
    }),
    categories: categoriesRows,
    payees: payeesRows,
  };
}

operation(reportsRouter, "GET", "/history", "monthly_history",
  "Get income and spending for 1 to 24 budget months, oldest first.", reportHistoryQuery, (c, query) => {
  const rawMonths = query.months;
  const months = rawMonths === undefined ? 6 : Number(rawMonths);
  if (!Number.isInteger(months) || months < 1 || months > 24) throw new DomainError("months must be an integer between 1 and 24", 400, "invalid_period");
  const db = c.get("db");
  const startDay = salaryDay(db);
  const endMonth = query.endMonth ?? monthContaining(householdToday(db), startDay);
  return c.json(historyRows(db, startDay, endMonth, months));
});

function historyRows(db: Db, startDay: number, endMonth: string, months: number, through?: string) {
  const first = monthWindow(addMonths(endMonth, 1 - months), startDay);
  const last = monthWindow(endMonth, startDay);
  const totals = monthlyTotals(periodFlowsByMonthAndCategory(db, first.startDate,
    through && through < last.endDate ? through : last.endDate, startDay));
  const rows = Array.from({ length: months }, (_, i) => {
    const span = monthWindow(addMonths(first.month, i), startDay);
    return { ...span, endDate: through && through < span.endDate ? through : span.endDate, ...totals(span.month) };
  });
  return rows;
}

const rangeQuery = { startMonth: monthField.optional(), endMonth: monthField.optional() };
const ageQuery = z.strictObject(rangeQuery);
const recurringQuery = z.strictObject({ asOf: ymdField.optional() });
const id = z.string().min(1).max(128);
const filterIds = z.union([id, z.array(id).min(1).max(500)]).optional();
const flowQuery = z.strictObject({ ...rangeQuery, categoryId: filterIds, accountId: filterIds });

function insightsContext(c: Context<AppEnv>, query: { startMonth?: string; endMonth?: string }) {
  const db = c.get("db");
  const today = householdToday(db);
  return { db, today, range: resolveRange(db, today, query.startMonth, query.endMonth) };
}

function flowFilter({ accountId, categoryId }: z.output<typeof flowQuery>) {
  return { accountIds: list(accountId), categoryIds: list(categoryId) };
}

operation(reportsRouter, "GET", "/breakdown", "spending_breakdown",
  "Group spending by category and merchant over a month range.", flowQuery, (c, input) => {
  const filter = flowFilter(input);
  const { db, range } = insightsContext(c, input);
  return c.json(spendingBreakdown(db, range, filter));
});

operation(reportsRouter, "GET", "/trends", "spending_trends",
  "Compare monthly spending across categories.", flowQuery, (c, input) => {
  const filter = flowFilter(input);
  const { db, range } = insightsContext(c, input);
  return c.json(spendingTrends(db, range, filter));
});

operation(reportsRouter, "GET", "/income-expense", "income_expense",
  "Compare income and expenses across months.", flowQuery, (c, input) => {
  const filter = flowFilter(input);
  const { db, range } = insightsContext(c, input);
  return c.json(incomeExpense(db, range, filter));
});

operation(reportsRouter, "GET", "/age-of-money", "age_of_money",
  "Measure how long money stayed available before spending.", ageQuery, (c, input) => {
  const { db, today, range } = insightsContext(c, input);
  return c.json(ageOfMoneyHistory(db, range, today));
});

/** Scheduled bills due in the next 30 days, monthly committed-vs-actual history and price or staleness flags. */
operation(reportsRouter, "GET", "/recurring", "recurring_report",
  "See upcoming bills, recurring charges and price changes.", recurringQuery, (c, query) => {
  const db = c.get("db");
  return c.json(recurringReport(db, query.asOf ?? householdToday(db), readSettings(db).timezone));
});

operation(reportsRouter, "GET", "/spending-room", "spending_room",
  "See everyday funds through the next deposit or the end of the plan.", null,
  c => c.json(spendingRoom(c.get("db"))));

operation(reportsRouter, "GET", "/places", "spending_places",
  "See where money was spent: purchases less refunds that have a location, grouped by place, with the transactions at each. Largest first.", reportPeriodQuery, (c, input) => {
    const startDate = reportDate(input.startDate, "startDate");
    const endDate = reportDate(input.endDate, "endDate");
    assertDateWindow(startDate, endDate);
    return c.json(spendingPlaces(c.get("db"), startDate, endDate));
  });

const minor = z.string().regex(/^\d+$/).refine(s => Number.isSafeInteger(Number(s))).optional();
operation(reportsRouter, "GET", "/goals", "goal_outlook",
  "Project dated goals, and cards with a payoff target, with an optional monthly contribution. The result includes the first contribution date.",
  z.strictObject({ categoryId: id.optional(), monthlyCents: minor }), (c, input) => {
    const rows = goals(c.get("db"), input.categoryId, input.monthlyCents === undefined ? undefined : Number(input.monthlyCents));
    // What is owed on a card is an account balance.
    const app = c.get("app");
    return c.json(app && !app.access.accounts ? rows.filter(goal => goal.owedCents === undefined) : rows);
  });

operation(reportsRouter, "GET", "/forecast", "compare_forecast",
  "Compare scheduled balances with everyday spending, an extra cost and a spending cut per month.",
  z.strictObject({ months: z.enum(["3", "6", "12"]).optional(), everydayCents: minor, extraCents: minor, cutCents: minor }),
  (c, input) => c.json(forecast(c.get("db"), Number(input.months ?? 6), Number(input.everydayCents ?? 0),
    Number(input.extraCents ?? 0), Number(input.cutCents ?? 0))));

const LARGEST_CHANGES = 5;

function biggestChanges(rows: { categoryId: string | null; name: string; deltaCents: number | null }[]): MonthReview["changes"] {
  const moved = rows.flatMap(({ categoryId, name, deltaCents }) => deltaCents ? [{ categoryId, name, deltaCents }] : [])
    .sort((a, b) => Math.abs(b.deltaCents) - Math.abs(a.deltaCents) || a.name.localeCompare(b.name));
  const sum = (list: typeof moved) => list.reduce((total, row) => total + row.deltaCents, 0);
  const others = moved.slice(LARGEST_CHANGES);
  return { largest: moved.slice(0, LARGEST_CHANGES), otherCount: others.length, otherCents: sum(others), totalCents: sum(moved) };
}

operation(reportsRouter, "GET", "/review", "monthly_review",
  "Review recorded income, spending, merchants and category changes for a budget month.",
  z.strictObject({ month: monthField.optional() }), (c, input) => {
    const db = c.get("db");
    const today = householdToday(db);
    const startDay = salaryDay(db);
    const current = monthContaining(today, startDay);
    const month = input.month ?? current;
    if (month > current) throw new DomainError("Choose a current or past month.", 400, "invalid_period");
    const window = monthWindow(month, startDay);
    const end = today < window.endDate ? today : window.endDate;
    const report = periodReport(db, window.startDate, end);
    const prior = monthWindow(addMonths(month, -1), startDay);
    const elapsedEnd = addDays(prior.startDate, dayDiff(end, window.startDate));
    const before = periodReport(db, prior.startDate, end < window.endDate && elapsedEnd < prior.endDate ? elapsedEnd : prior.endDate);
    const previous = before.days.some(d => d.count) ? { startDate: before.startDate, endDate: before.endDate } : null;
    const previousAmounts = new Map(before.categories.map(row => [row.categoryId, row.spendingCents]));
    const now = new Map(report.categories.map(row => [row.categoryId, row]));
    for (const row of before.categories) {
      if (!now.has(row.categoryId)) now.set(row.categoryId, { ...row, spendingCents: 0, count: 0 });
    }
    const reviewed = [...now.values()].map(row => ({
      ...row, deltaCents: previous ? row.spendingCents - (previousAmounts.get(row.categoryId) ?? 0) : null,
    }));
    const result: MonthReview = {
      goalAssignments: db.select({ categoryId: budgets.categoryId, name: categories.name, assignedCents: budgets.assignedCents })
        .from(budgets).innerJoin(categories, eq(categories.id, budgets.categoryId))
        .innerJoin(categoryTargets, eq(categoryTargets.categoryId, budgets.categoryId))
        .where(and(eq(budgets.month, month), eq(categoryTargets.kind, "by_date"), lte(categoryTargets.startMonth, month),
          or(isNull(categoryTargets.endMonth), gte(categoryTargets.endMonth, month)), sql`${budgets.assignedCents} <> 0`))
        .orderBy(categories.name).all(),
      month, startDate: report.startDate, endDate: end, incomeCents: report.incomeCents,
      investingCents: report.investingCents, spendingCents: report.spendingCents, refundsCents: report.refundsCents, netCents: report.netCents,
      previous, categories: reviewed, changes: previous && biggestChanges(reviewed),
      payees: report.payees, history: historyRows(db, startDay, month, 6, end),
    };
    return c.json(result);
  });
