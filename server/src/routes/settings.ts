import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { validatedTimezone } from "../config.ts";
import { settings } from "../db/schema.ts";
import { readSettings, SETTINGS_ID } from "../ledger/settings.ts";
import { recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { operation } from "./operation.ts";

// The currency is locked at first boot, so it is read-only here.
export const patchBody = z.strictObject({
  salaryDay: z.number().int().min(1).max(28).optional(),
  timezone: z.string().min(1).max(64).transform((value, ctx) => {
    try {
      return validatedTimezone(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "must be an IANA timezone such as Asia/Kolkata" });
      return z.NEVER;
    }
  }).optional(),
});

export const settingsRouter = new Hono<AppEnv>();

operation(settingsRouter, "GET", "/", "get_settings",
  "Read currency, minor digits, timezone and budget start day.", null, (c) => c.json(readSettings(c.get("db"))));

operation(settingsRouter, "PATCH", "/", "update_settings",
  "Set the timezone or the day the budget month starts.", patchBody, (c, body) => {
  const db = c.get("db");
  recordCommand(db, (tx) => {
    tx.update(settings).set({ ...body, updatedAt: nowMs() }).where(eq(settings.id, SETTINGS_ID)).run();
  });
  return c.json(readSettings(db));
});
