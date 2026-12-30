import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { validatedTimezone } from "../config.ts";
import type { Db } from "../db/index.ts";
import { settings } from "../db/schema.ts";
import { currencyLocked, readSettings, SETTINGS_ID } from "../ledger/settings.ts";
import { recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { operation } from "./operation.ts";

const currencies = new Set(Intl.supportedValuesOf("currency"));

export const patchBody = z.strictObject({
  currencyCode: z.string().trim().toUpperCase().refine(code => currencies.has(code), "Use a currency code such as INR.")
    .describe("Only while the ledger holds no accounts or amounts").optional(),
  salaryDay: z.number().int().min(1).max(28).optional(),
  timezone: z.string().min(1).max(64).transform((value, ctx) => {
    try {
      return validatedTimezone(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "Choose a timezone by its full name, such as Europe/London." });
      return z.NEVER;
    }
  }).optional(),
});

const view = (db: Db) => ({ ...readSettings(db), currencyLocked: currencyLocked(db) });

export const settingsRouter = new Hono<AppEnv>();

operation(settingsRouter, "GET", "/", "get_settings",
  "Read currency, minor digits, timezone and budget start day.", null, (c) => c.json(view(c.get("db"))),
  { reply: z.object({ currencyCode: z.string(), minorDigits: z.int(), timezone: z.string(), salaryDay: z.int(), currencyLocked: z.boolean() }) });

operation(settingsRouter, "PATCH", "/", "update_settings",
  "Set the timezone, the day the budget month starts, or the currency of an empty ledger.", patchBody, (c, body) => {
  const db = c.get("db");
  recordCommand(db, (tx) => {
    tx.update(settings).set({ ...body, updatedAt: nowMs() }).where(eq(settings.id, SETTINGS_ID)).run();
  });
  return c.json(view(db));
});
