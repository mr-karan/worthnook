import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { computeMonthAhead } from "../repos/month_ahead.ts";
import { todayInTimezone } from "../time.ts";
import { registerContracts } from "./_fields.ts";

const monthAheadQuery = z.strictObject({});

export const monthAheadRouter = new Hono<AppEnv>();

monthAheadRouter.get("/", (c) => {
  monthAheadQuery.parse(c.req.query());
  return c.json(computeMonthAhead(c.get("db"), todayInTimezone(c.get("config").timezone)));
});

const ymd = z.string().describe("YYYY-MM-DD in the household timezone.");
const month = z.string().describe("YYYY-MM household month.");
const cents = z.number().int();
const monthAheadResponse = z.object({
  today: ymd,
  month: month.describe("The household month that holds today."),
  state: z.enum(["ahead", "current", "behind", "no_targets"])
    .describe("ahead: next month is funded. current: only this month is funded. behind: this month is not funded. no_targets: no category has a target, so funding cannot be measured."),
  fundedThrough: ymd.nullable().describe("The last day of the last funded month in a row from this month. A month is funded when every target is met, no category is overspent and Ready to Assign is not negative."),
  daysAhead: z.number().int().describe("Days from today to fundedThrough. Zero when this month is not funded."),
  next: z.object({
    month, startDate: ymd, endDate: ymd,
    targetsCostCents: cents.describe("What next month's targets ask before any carried balance."),
    neededCents: cents.describe("Next month's targetsNeededCents: the targets' need after carried balances."),
    assignedCents: cents.describe("Money assigned to next month now."),
    toGoCents: cents.describe("Next month's underfundedCents."),
    assignableCents: cents.describe("What Auto-Assign underfunded would add to next month now; never more than next month's Ready to Assign."),
  }),
  expectedIncome: z.object({
    cents: cents.nullable().describe("The lower middle of the last three complete months' income. Null with no complete month of income."),
    basisMonths: z.number().int().describe("Complete months with income that the figure reads, at most 3."),
  }),
}).meta({ id: "MonthAhead" });

registerContracts("/api/v1/budget/month-ahead", {
  "GET /": { summary: "Read whether next month is funded before it starts", query: monthAheadQuery,
    description: "Checks this month and the two after it against their targets, and reports how far ahead the plan is funded, what funding next month at its targets would assign, and the expected income that pays for it. Nothing is written.",
    responses: { 200: monthAheadResponse } },
});
