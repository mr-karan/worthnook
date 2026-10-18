import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { CADENCES, recurringReport } from "../reports/recurring.ts";
import { isValidYmd, todayInTimezone } from "../time.ts";
import { registerContracts } from "./_fields.ts";

const recurringQuery = z.strictObject({ asOf: z.string().optional() });

export const reportsRecurringRouter = new Hono<AppEnv>();

reportsRecurringRouter.get("/", (c) => {
  const query = recurringQuery.parse(c.req.query());
  const timezone = c.get("config").timezone;
  const asOf = query.asOf ?? todayInTimezone(timezone);
  if (!isValidYmd(asOf)) throw new DomainError("asOf must be a valid YYYY-MM-DD date", 400, "invalid_period");
  return c.json(recurringReport(c.get("db"), asOf, timezone));
});

const flagSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("price_change"), recurrenceId: z.string(), payeeName: z.string().nullable(),
    expectedCents: z.number().int(), latestCents: z.number().int(), latestDate: z.string(),
  }),
  z.object({
    kind: z.literal("stale"), recurrenceId: z.string(), payeeName: z.string().nullable(),
    expectedSince: z.string(), lastSeenDate: z.string().nullable(),
  }),
]);

const recurringReportSchema = z.object({
  asOf: z.string(),
  upcoming: z.array(z.object({
    recurrenceId: z.string(), date: z.string(), payeeName: z.string().nullable(), amountCents: z.number().int(),
    accountId: z.string(), accountName: z.string(), categoryId: z.string().nullable(), notes: z.string().nullable(),
    cadence: z.enum(CADENCES), interval: z.number().int(),
  })),
  monthly: z.array(z.object({ month: z.string(), actualCents: z.number().int(), committedCents: z.number().int() })),
  flags: z.array(flagSchema),
});

registerContracts("/api/v1/reports/recurring", {
  "GET /": { summary: "Read upcoming scheduled payments and their flags", query: recurringQuery,
    description: "Scheduled rows due after asOf (default today), and flags for a schedule whose latest charge changed price or that stopped appearing.",
    errors: { 400: { description: "asOf is not a valid date.", codes: ["invalid_period", "validation_failed"] } },
    responses: { 200: recurringReportSchema } },
});
