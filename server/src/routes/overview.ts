import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { householdToday, readSettings } from "../ledger/settings.ts";
import { computeOverview, computeOverviewComparison } from "../repos/overview.ts";
import { overviewPeriod } from "../repos/overview_period.ts";
import { ymdField } from "./_fields.ts";
import { operation } from "./operation.ts";

const overviewQuery = z.strictObject({
  asOf: ymdField.optional(),
  period: z.enum(["month"]).default("month"),
});

export const overviewRouter = new Hono<AppEnv>();

/** spendingCents is gross minus refunds and incomeCents excludes refunds; /reports/* agree to the cent for the same window. */
operation(overviewRouter, "GET", "/", "overview",
  "Get spending, income and comparisons through a date.", overviewQuery, (c, { asOf: requested, period: kind }) => {
  const db = c.get("db");
  const today = householdToday(db);
  const asOf = requested ?? today;
  if (asOf > today) throw new DomainError("Overview actuals cannot use a future asOf date", 400, "invalid_period");
  const { currencyCode, salaryDay } = readSettings(db);
  const period = overviewPeriod(asOf, today, kind, salaryDay);
  const overview = computeOverview(db, period.startDate, period.endDate);
  return c.json({
    period,
    currencyCode,
    ...overview,
    comparison: computeOverviewComparison(db, period, overview.flows),
  });
});
