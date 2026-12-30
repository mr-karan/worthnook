import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { householdToday } from "../ledger/settings.ts";
import { cashFlow, reconcileAccount, reviewAccount } from "../repos/cash_flow.ts";
import { addDays } from "../time.ts";
import { assertDateWindow, moneyField, ymdField } from "./_fields.ts";
import { operation } from "./operation.ts";

const query = z.strictObject({
  accountId: z.string().min(1).optional(), through: ymdField.optional(),
  skipIncome: z.string().min(1).max(160).optional().describe("Omit one expected deposit from the projection. Use its incomeKey from a previous cash_flow result."),
});
const reconciliation = z.strictObject({
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  transactionIds: z.array(z.string().min(1)).max(5000).describe("Toggle cleared status for these reviewed entries. Use [] if already correct."),
  statementBalanceCents: moneyField.describe("Posted bank balance, excluding pending charges. Use negative amounts for card debt."),
  adjustmentCents: moneyField.optional()
    .describe("Logs one Balance adjustment entry, dated today, for a difference nobody can explain. It must make the balances match exactly. Ask the person first."),
});

export const cashFlowRouter = new Hono<AppEnv>();

operation(cashFlowRouter, "GET", "/cash-flow", "cash_flow",
  "Project each account through a date (default 30 days ahead). Compare with and without expected deposits. No money is assigned.", query, (c, input) => {
    const db = c.get("db");
    const today = householdToday(db);
    const through = input.through ?? addDays(today, 30);
    assertDateWindow(today, through);
    return c.json(cashFlow(db, today, through, input.accountId, input.skipIncome));
  });

operation(cashFlowRouter, "GET", "/accounts/:id/reconcile", "review_account",
  "Check the posted balance through today. Lists pending entries and the last 30 days of cleared activity.", null,
  c => c.json(reviewAccount(c.get("db"), c.req.param("id"))));

operation(cashFlowRouter, "POST", "/accounts/:id/reconcile", "reconcile_account",
  "Use the revision from review_account. Change cleared flags only if the resulting balance exactly matches the statement. Every entry it counts is then marked reconciled.", reconciliation,
  (c, input) => c.json(reconcileAccount(c.get("db"), c.req.param("id"), input)));
