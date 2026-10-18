import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { settings } from "../db/schema.ts";
import { SETTINGS_ID } from "../ledger/currency.ts";
import { recordCommand } from "../repos/command.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { nowMs } from "../time.ts";
import { readJson, registerContracts } from "./_fields.ts";

const salaryDayBody = z.strictObject({ salaryDay: z.number().int().min(1).max(28) });
const salaryDayResponse = z.strictObject({ salaryDay: z.number().int().min(1).max(28) });
const noQuery = z.strictObject({});

export const settingsRouter = new Hono<AppEnv>();

settingsRouter.get("/salary-day", (c) => {
  noQuery.parse(c.req.query());
  return c.json({ salaryDay: salaryDay(c.get("db")) });
});

settingsRouter.put("/salary-day", async (c) => {
  noQuery.parse(c.req.query());
  const db = c.get("db");
  const body = salaryDayBody.parse(await readJson(c));
  const at = nowMs();
  recordCommand(db, (tx) => {
    const updated = tx.update(settings)
      .set({ salaryDay: body.salaryDay, updatedAt: at })
      .where(eq(settings.id, SETTINGS_ID))
      .returning({ id: settings.id }).all();
    if (updated.length !== 1) throw new Error("settings has no household row");
  });
  return c.json({ salaryDay: body.salaryDay });
});

registerContracts("/api/v1/settings", {
  "GET /salary-day": { query: noQuery, responses: { 200: salaryDayResponse } },
  "PUT /salary-day": { query: noQuery, body: salaryDayBody, responses: { 200: salaryDayResponse } },
});
