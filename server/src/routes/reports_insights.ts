import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import type { FlowFilter } from "../repos/overview.ts";
import {
  ageOfMoneyHistory, incomeExpense, MAX_RANGE_MONTHS, netWorth, resolveRange, spendingBreakdown, spendingTrends,
} from "../reports/insights.ts";
import { todayInTimezone } from "../time.ts";
import { monthField, registerContracts, repeatedParam } from "./_fields.ts";

const MAX_FILTER_IDS = 500;

const range = {
  startMonth: monthField.optional().describe("First household month. Omitted: the month of the first recorded row (All Dates)."),
  endMonth: monthField.optional().describe("Last household month. Omitted: the current household month."),
};
const accountId = repeatedParam("Only rows in ANY of these accounts. Omitted: all accounts.");
const categoryId = repeatedParam("Only rows in ANY of these categories. Omitted: all categories.");

const flowQuery = z.strictObject({ ...range, categoryId, accountId });
const netWorthQuery = z.strictObject({ ...range, accountId });
const ageOfMoneyQuery = z.strictObject(range);

function ids(c: Context<AppEnv>, key: string): string[] | undefined {
  const values = c.req.queries(key);
  if (values === undefined || values.length === 0) return undefined;
  if (values.length > MAX_FILTER_IDS || values.some((value) => value === "" || value.length > 128)) {
    throw new DomainError(`${key} takes up to ${MAX_FILTER_IDS} non-empty ids`, 400, "validation_failed");
  }
  return [...new Set(values)];
}

function context(c: Context<AppEnv>, query: { startMonth?: string; endMonth?: string }) {
  const db = c.get("db");
  const today = todayInTimezone(c.get("config").timezone);
  return { db, today, range: resolveRange(db, today, query.startMonth, query.endMonth) };
}

function flowFilter(c: Context<AppEnv>): FlowFilter {
  return { accountIds: ids(c, "accountId"), categoryIds: ids(c, "categoryId") };
}

export const reportsInsightsRouter = new Hono<AppEnv>();

reportsInsightsRouter.get("/breakdown", (c) => {
  const { db, range } = context(c, flowQuery.parse(c.req.query()));
  return c.json(spendingBreakdown(db, range, flowFilter(c)));
});

reportsInsightsRouter.get("/trends", (c) => {
  const { db, range } = context(c, flowQuery.parse(c.req.query()));
  return c.json(spendingTrends(db, range, flowFilter(c)));
});

reportsInsightsRouter.get("/income-expense", (c) => {
  const { db, range } = context(c, flowQuery.parse(c.req.query()));
  return c.json(incomeExpense(db, range, flowFilter(c)));
});

reportsInsightsRouter.get("/net-worth", (c) => {
  const { db, today, range } = context(c, netWorthQuery.parse(c.req.query()));
  return c.json(netWorth(db, range, today, ids(c, "accountId")));
});

reportsInsightsRouter.get("/age-of-money", (c) => {
  const { db, today, range } = context(c, ageOfMoneyQuery.parse(c.req.query()));
  return c.json(ageOfMoneyHistory(db, range, today));
});

const cents = z.number().int();
const rangeHeader = {
  startMonth: z.string(), endMonth: z.string(), startDate: z.string(), endDate: z.string(),
  monthCount: z.number().int().describe("Household months in the range, the current partial month included."),
  dayCount: z.number().int().describe("Every day of the range, future days included."),
};
const monthSpan = z.object({ month: z.string(), startDate: z.string(), endDate: z.string() });
const categoryRef = {
  categoryId: z.string().nullable().describe("Null for rows with no category."),
  name: z.string(), groupId: z.string().nullable(), groupName: z.string(),
};
const shareField = z.number().nullable().describe("spendingCents over the total; null when the total is not positive.");

const breakdownResponse = z.object({
  ...rangeHeader,
  grossCents: cents, refundsCents: cents,
  spendingCents: cents.describe("Gross minus refunds, as periodFlows() defines it."),
  categories: z.array(z.object({ ...categoryRef, spendingCents: cents, transactionCount: z.number().int(), share: shareField })),
  groups: z.array(z.object({ groupId: z.string().nullable(), name: z.string(), spendingCents: cents, share: shareField })),
  stats: z.object({
    averageMonthlyCents: cents.describe("spendingCents over monthCount, rounded half away from zero."),
    averageDailyCents: cents.describe("spendingCents over dayCount, rounded half away from zero."),
    mostFrequentCategory: z.object({ categoryId: z.string().nullable(), name: z.string(), transactionCount: z.number().int() }).nullable()
      .describe("The category with the most spending rows, refunds included."),
    largestOutflow: z.object({
      transactionId: z.string(), date: z.string(), payeeName: z.string().nullable(), categoryId: z.string().nullable(),
      categoryName: z.string(), amountCents: cents.describe("Signed, in the plan currency."),
    }).nullable(),
  }),
});

const trendsResponse = z.object({
  ...rangeHeader,
  totalCents: cents,
  averageCents: cents.describe("totalCents over monthCount, rounded half away from zero."),
  categories: z.array(z.object({ ...categoryRef, spendingCents: cents })),
  groups: z.array(z.object({ groupId: z.string().nullable(), name: z.string(), spendingCents: cents })),
  months: z.array(monthSpan.extend({
    spendingCents: cents,
    changeFromAverageCents: cents.describe("spendingCents minus averageCents."),
    categories: z.array(z.object({ categoryId: z.string().nullable(), spendingCents: cents })),
    groups: z.array(z.object({ groupId: z.string().nullable(), spendingCents: cents })),
  })),
});

const gridLine = { cells: z.array(cents).describe("One figure per month, in `months` order."), averageCents: cents, totalCents: cents };

const incomeExpenseResponse = z.object({
  ...rangeHeader,
  months: z.array(monthSpan),
  income: z.object({
    rows: z.array(z.object({ ...categoryRef, ...gridLine })),
    totals: z.object(gridLine),
  }),
  expenses: z.object({
    groups: z.array(z.object({
      groupId: z.string().nullable(), name: z.string(), ...gridLine,
      categories: z.array(z.object({ categoryId: z.string().nullable(), name: z.string(), ...gridLine })),
    })),
    totals: z.object(gridLine).describe("Spending per month: gross minus refunds."),
  }),
  netIncome: z.object(gridLine).describe("Income minus expenses."),
});

const netWorthResponse = z.object({
  ...rangeHeader,
  asOf: z.string(),
  assetsCents: cents, debtsCents: cents, netCents: cents,
  accounts: z.array(z.object({
    id: z.string(), name: z.string(), kind: z.string(), side: z.enum(["asset", "debt"]), balanceCents: cents, balancePlanCents: cents,
  })),
  months: z.array(z.object({
    month: z.string(), asOf: z.string(), assetsCents: cents, debtsCents: cents, netCents: cents,
    changeCents: cents.describe("netCents minus the previous month's."),
  })),
});

const ageOfMoneyResponse = z.object({
  ...rangeHeader,
  asOf: z.string(),
  days: z.number().int().nullable().describe("Age of Money today."),
  months: z.array(z.object({ month: z.string(), asOf: z.string().describe("The month end, or today for the current month."), days: z.number().int().nullable() })),
});

const rangeErrors = { 400: { description: `Months are invalid, reversed, more than ${MAX_RANGE_MONTHS} apart, or a filter is malformed.`, codes: ["invalid_period", "validation_failed"] } };

registerContracts("/api/v1/reports", {
  "GET /breakdown": { summary: "Read the Spending Breakdown report", query: flowQuery, errors: rangeErrors,
    description: "Spending per category and group with shares, plus average monthly and daily spending, the most frequent category and the largest outflow. Spending is gross minus refunds; refunds net inside their category.",
    responses: { 200: breakdownResponse } },
  "GET /trends": { summary: "Read the Spending Trends report", query: flowQuery, errors: rangeErrors,
    description: "Spending per household month, split by category and group, with the range average and each month's change from it.",
    responses: { 200: trendsResponse } },
  "GET /income-expense": { summary: "Read the Income v Expense report", query: flowQuery, errors: rangeErrors,
    description: "A month by category grid: income categories, expense categories under their groups with group subtotals, total income, total expenses and net income, each with an average and a total. Opening balances are not income.",
    responses: { 200: incomeExpenseResponse } },
  "GET /net-worth": { summary: "Read the Net Worth report", query: netWorthQuery, errors: rangeErrors,
    description: "Assets, debts and net at each month end (today for the current month) with the change from the month before, for all open accounts or the chosen ones. The top-level figures are today's.",
    responses: { 200: netWorthResponse } },
  "GET /age-of-money": { summary: "Read the Age of Money report", query: ageOfMoneyQuery, errors: rangeErrors,
    description: "Age of Money today and as of each month end: the average age of the last ten cash outflows fully covered by earlier inflows.",
    responses: { 200: ageOfMoneyResponse } },
});
