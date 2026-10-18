import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { computeOverview, computeOverviewComparison } from "../repos/overview.ts";
import { overviewPeriod } from "../repos/overview_period.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { todayInTimezone } from "../time.ts";
import { registerContracts } from "./_fields.ts";
import { flowResponse, transactionResponse } from "./_responses.ts";
import { jsonError } from "../errors.ts";

/** Also the pace report's query: both select a period the same way. */
export const overviewQuery = z.strictObject({
  asOf: z.iso.date().refine((value) => !value.startsWith("0000"), "year must be positive").optional()
    .describe("The last day of the window, YYYY-MM-DD, not after the household's today. Default today."),
  period: z.enum(["month"]).default("month")
    .describe("The configured household month holding asOf. Unset start day is 1."),
});

export const overviewRouter = new Hono<AppEnv>();

overviewRouter.get("/", (c) => {
  const { asOf: requested, period: kind } = overviewQuery.parse(c.req.query());
  const config = c.get("config");
  const today = todayInTimezone(config.timezone);
  const asOf = requested ?? today;
  if (asOf > today) return jsonError(c, 400, "invalid_period", "Overview actuals cannot use a future asOf date");
  const period = overviewPeriod(asOf, today, kind, salaryDay(c.get("db")));
  const actuals = computeOverview(c.get("db"), period.startDate, period.endDate);
  return c.json({
    period,
    currencyCode: config.defaultCurrency,
    ...actuals,
    comparison: computeOverviewComparison(c.get("db"), period),
  });
});

const ymd = z.string().describe("YYYY-MM-DD in the household timezone.");
const window = z.object({ startDate: ymd, endDate: ymd });
export const overviewPeriodResponse = z.object({
  month: z.string().describe("YYYY-MM of the month in which the configured start occurs."),
  kind: z.literal("month"), startDate: ymd, endDate: ymd.describe("asOf: the window closes on the day asked for, not on the full month's end."),
  cycleEnd: ymd.describe("The last day of the full month."), salaryDay: z.number().int(),
  today: ymd.describe("The household's today; clients take their date from here, never from the device clock."),
  isCurrent: z.boolean(), previousAsOf: ymd.describe("asOf for the previous period, for paging back."),
  nextAsOf: ymd.nullable().describe("asOf for the next period, or null when this one is current."),
  comparison: z.object({
    days: z.number().int(), shortened: z.boolean().describe("True when the previous period was shorter than the elapsed days, so both windows were cut to it."),
    current: window, previous: window,
  }).describe("The like-for-like windows the comparison figures use: the same number of elapsed days in this period and the previous one."),
}).meta({ id: "OverviewPeriod" });
const overviewComparisonResponse = z.discriminatedUnion("available", [
  z.object({ available: z.literal(true), currentSpendingCents: z.number().int(), previousSpendingCents: z.number().int(),
    deltaCents: z.number().int().nullable().describe("Null when the previous window had no spending rows: an empty window is not proof of zero spending.") }),
  z.object({ available: z.literal(false), reason: z.string() }),
]).meta({ id: "OverviewComparison" });

registerContracts("/api/v1/overview", {
  "GET /": { summary: "Read the period's spending, income and top categories", query: overviewQuery,
    description: "The one authoritative set of period figures. spendingCents is gross minus refunds, incomeCents excludes refunds; /reports/* agree with these to the cent for the same window. categories holds the five largest spending categories; otherCategoryCents is the rest. recentActivity is the five newest rows in the window, not a page.",
    responses: { 200: z.object({
      period: overviewPeriodResponse,
      currencyCode: z.string(), flows: flowResponse,
      categories: z.array(z.object({ categoryId: z.string().nullable(), name: z.string(), cents: z.number().int() })),
      otherCategoryCents: z.number().int(), recentActivity: z.array(transactionResponse),
      comparison: overviewComparisonResponse,
    }) },
    errors: { 400: { description: "asOf is after the household's today, or a parameter is malformed.", codes: ["invalid_period", "validation_failed"] } } },
});
