import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { overviewPeriod } from "../repos/overview_period.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { computePace } from "../reports/pace.ts";
import { todayInTimezone } from "../time.ts";
import { registerContracts } from "./_fields.ts";
import { overviewPeriodResponse, overviewQuery } from "./overview.ts";
import { jsonError } from "../errors.ts";

export const reportsPaceRouter = new Hono<AppEnv>();

/** Selects the period exactly as `/api/v1/overview` does, so the line and the hero describe one window. */
reportsPaceRouter.get("/", (c) => {
  const { asOf: requested, period: kind } = overviewQuery.parse(c.req.query());
  const config = c.get("config");
  const today = todayInTimezone(config.timezone);
  const asOf = requested ?? today;
  if (asOf > today) return jsonError(c, 400, "invalid_period", "Pace cannot use a future asOf date");
  const db = c.get("db");
  const period = overviewPeriod(asOf, today, kind, salaryDay(db));
  return c.json({ period, ...computePace(db, period) });
});

const cents = z.number().int();
const window = z.object({ startDate: z.string(), endDate: z.string() });

export const paceResponse = z.object({
  period: overviewPeriodResponse,
  days: z.array(z.object({
    day: z.number().int(), date: z.string(),
    currentCents: cents.nullable(), previousCents: cents.nullable(), medianCents: cents.nullable(),
  })),
  previous: window.nullable(),
  medianPeriodCount: z.number().int(),
  latest: z.object({ day: z.number().int(), spentCents: cents, usualCents: cents.nullable(), deltaCents: cents.nullable() }),
});

registerContracts("/api/v1/reports/pace", {
  "GET /": { summary: "Read the spending pace for the Overview period", query: overviewQuery,
    description: "Cumulative spending per day of the household month holding asOf, beside the previous month and the median of up to six earlier months. Selects the window exactly as /overview does, so its last figure is the Overview spending.",
    responses: { 200: paceResponse },
    errors: { 400: { description: "asOf is after the household's today, or a parameter is malformed.", codes: ["invalid_period", "validation_failed"] } } },
});
