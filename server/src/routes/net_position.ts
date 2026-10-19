import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { monthContaining } from "../month.ts";
import { netPosition, netPositionHistory } from "../reports/net_position.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { todayInTimezone } from "../time.ts";
import { registerContracts } from "./_fields.ts";

const netPositionQuery = z.strictObject({ months: z.string().optional() });

export const netPositionRouter = new Hono<AppEnv>();

netPositionRouter.get("/", (c) => {
  const query = netPositionQuery.parse(c.req.query());
  const months = query.months === undefined ? 12 : Number(query.months);
  if (!Number.isInteger(months) || months < 1 || months > 24) {
    throw new DomainError("months must be an integer between 1 and 24", 400, "invalid_period");
  }
  const db = c.get("db");
  const today = todayInTimezone(c.get("config").timezone);
  const currentMonth = monthContaining(today, salaryDay(db));
  return c.json({ asOf: today, ...netPosition(db, today), months: netPositionHistory(db, months, currentMonth, today) });
});

const cents = z.number().int();

export const netPositionResponse = z.object({
  asOf: z.string().describe("The household's today. Rows dated after it are left out."),
  assetsCents: cents.describe("On-budget cash plus tracking assets, plus any card, loan or liability in credit."),
  debtsCents: cents.describe("Card, loan and tracking liability balances owed, positive while owed. Never holds a credit."),
  netCents: cents.describe("assetsCents minus debtsCents."),
  accounts: z.array(z.object({
    id: z.string(), name: z.string(), kind: z.string(), side: z.enum(["asset", "debt"]).describe("A card, loan or liability in credit reads as asset."), balanceCents: cents.describe("In the account currency."), balancePlanCents: cents.describe("In the plan currency; the figure the totals add."),
  })),
  months: z.array(z.object({
    month: z.string(), asOf: z.string(), assetsCents: cents, debtsCents: cents, netCents: cents,
    changeCents: cents.describe("netCents minus the previous month's."),
  })),
});

registerContracts("/api/v1/net-position", {
  "GET /": { summary: "Read the net position", query: netPositionQuery,
    description: "What the household holds minus what it owes, from open account balances, with month-end history. Assets are on-budget cash and tracking assets; debts are cards, loans and tracking liabilities. Off-budget cash accounts and archived accounts are left out, and there is no investment valuation.",
    responses: { 200: netPositionResponse } },
});
