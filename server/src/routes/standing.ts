import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { computeStanding } from "../repos/standing.ts";
import { todayInTimezone } from "../time.ts";
import { registerContracts } from "./_fields.ts";

const standingQuery = z.strictObject({});

export const standingRouter = new Hono<AppEnv>();

standingRouter.get("/", (c) => {
  standingQuery.parse(c.req.query());
  const db = c.get("db");
  const config = c.get("config");
  const today = todayInTimezone(config.timezone);
  const standing = computeStanding(db, today, config.timezone);
  return c.json({ currencyCode: config.defaultCurrency, ...standing });
});

const ymd = z.string().describe("YYYY-MM-DD in the household timezone.");
const cents = z.number().int();
const standingResponse = z.object({
  currencyCode: z.string(),
  month: z.string().describe("YYYY-MM: the household month that holds today."),
  today: ymd,
  nextSalaryDate: ymd.describe("The first day of the next household month."),
  readyToAssign: z.object({
    cents: cents.describe("The plan's Ready to Assign for this month."),
    state: z.enum(["unassigned", "assigned", "over_assigned"]),
  }),
  spending: z.object({
    spentCents: cents.describe("This month's spending, gross minus refunds: the plan's totals.spendingCents."),
    leftCents: cents.describe("The sum of every positive Available outside card payment categories: what the plan still lets the household spend."),
  }),
  actions: z.object({
    overspent: z.object({
      cents: cents.describe("Total overspending, as a positive amount."),
      categories: z.array(z.object({ categoryId: z.string(), name: z.string(), availableCents: cents })),
    }),
    underfunded: z.object({ count: z.number().int(), cents: cents.describe("What the month's targets still need.") }),
    cardBills: z.array(z.object({
      accountId: z.string(), name: z.string(), dueDate: ymd,
      owedCents: cents.describe("The card balance owed now."),
      envelopeAvailableCents: cents.nullable().describe("The card payment envelope's Available. Null for an off-budget card."),
      shortCents: cents.describe("The part of owedCents the envelope does not hold. Zero means covered."),
      state: z.enum(["overdue", "short", "covered", "not_in_plan"]).describe("overdue when dueDate has passed, whatever the envelope holds; else not_in_plan for an off-budget card, short when shortCents is above zero, covered otherwise."),
    })).describe("Unpaid card bills due before nextSalaryDate, overdue ones included, soonest first. Cards without a statement or due day are left out."),
    bankMessages: z.object({
      count: z.number().int().describe("Bank messages the server could not book (pending or unreadable): the set GET /captures lists by default."),
    }),
  }),
  runway: z.object({
    months: z.number().nullable().describe("Months that on-budget cash, net of on-budget card debt, covers at the average spending, rounded down to 0.1. Null with no spending history."),
    averageMonthlySpendingCents: cents.nullable().describe("Average spending (gross minus refunds) of up to the last three complete months that have spending rows."),
    basisMonths: z.number().int().describe("How many complete months the average uses."),
    ageOfMoneyDays: z.number().int().nullable(),
  }),
  netPosition: z.object({
    assetsCents: cents.describe("What the household holds: on-budget cash and tracking assets. The same figure as /net-position."),
    debtsCents: cents.describe("What the household owes on cards, loans and tracking liabilities, as a positive amount."),
    netCents: cents.describe("assetsCents minus debtsCents."),
  }).describe("The /net-position totals for open accounts."),
  capture: z.object({
    lastReceivedAt: z.number().int().nullable().describe("Epoch ms of the newest stored bank message, any status. Null when none ever arrived."),
    daysSince: z.number().int().nullable().describe("Whole household days since that message; null with none."),
    state: z.enum(["never", "quiet", "active"]).describe("never: no bank message ever stored. quiet: none for 3 or more days, so the phone's capture shortcut may be off. active otherwise."),
  }).describe("Whether bank message capture looks alive, decided by the server."),
  setup: z.object({
    hasAccount: z.boolean().describe("True when any account is not archived."),
    hasAssigned: z.boolean().describe("True when any category has money assigned in any month."),
    hasTransaction: z.boolean().describe("True when the ledger holds any transaction."),
  }).describe("The first-run steps the household has done, read from stored state."),
}).meta({ id: "Standing" });

registerContracts("/api/v1/standing", {
  "GET /": { summary: "Read where the household's money stands", query: standingQuery,
    description: "The Overview's \"Where you stand\" figures for the household month that holds today: Ready to Assign, what needs action, runway and net position. Every figure is the server's; a client renders it and adds nothing.",
    responses: { 200: standingResponse } },
});
