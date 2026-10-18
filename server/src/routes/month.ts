import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { householdMonth, monthWindow } from "../month.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { todayInTimezone } from "../time.ts";
import { monthField, registerContracts } from "./_fields.ts";

const startDayField = z.string().regex(/^(?:[1-9]|1[0-9]|2[0-8])$/).transform(Number);
const query = z.strictObject({ month: monthField.optional(), startDay: startDayField.optional() });
export const monthResponse = z.strictObject({
  month: monthField, startDay: z.number().int().min(1).max(28), today: z.iso.date(), currentMonth: monthField,
  startDate: z.iso.date(), endDate: z.iso.date(), previousMonth: monthField, nextMonth: monthField,
  next: z.strictObject({ month: monthField, startDate: z.iso.date(), endDate: z.iso.date() }),
  elapsedDays: z.number().int().nonnegative(), totalDays: z.number().int().min(28).max(31),
});

export const monthRouter = new Hono<AppEnv>();
monthRouter.get("/", (c) => {
  const { month, startDay } = query.parse(c.req.query());
  const resolved = householdMonth(todayInTimezone(c.get("config").timezone), startDay ?? salaryDay(c.get("db")), month);
  return c.json({ ...resolved, next: monthWindow(resolved.nextMonth, resolved.startDay) });
});

registerContracts("/api/v1/month", {
  "GET /": { query, responses: { 200: monthResponse },
    summary: "Resolve a configured household month without changing the ledger",
    description: "YYYY-MM names the month in which the configured start day occurs. startDay is an optional preview candidate and never writes settings. Omission selects the month containing household today. endDate is the full inclusive end; elapsedDays is counted through today and clamped to the full window.",
  },
});
