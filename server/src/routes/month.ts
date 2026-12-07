import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { householdMonth, monthWindow } from "../month.ts";
import { monthField } from "./_fields.ts";

const startDayField = z.string().regex(/^(?:[1-9]|1[0-9]|2[0-8])$/).transform(Number);
const query = z.strictObject({ month: monthField.optional(), startDay: startDayField.optional() });

export const monthRouter = new Hono<AppEnv>();

/** Resolves a household month; `startDay` previews a candidate salary day without writing settings. */
monthRouter.get("/", (c) => {
  const db = c.get("db");
  const { month, startDay } = query.parse(c.req.query());
  const resolved = householdMonth(householdToday(db), startDay ?? salaryDay(db), month);
  return c.json({ ...resolved, next: monthWindow(resolved.nextMonth, resolved.startDay) });
});
