import { asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { withBalances } from "../accounts/balances.ts";
import type { AppEnv } from "../app.ts";
import { readOwner } from "../auth/owner.ts";
import { computeBillsSummary } from "../bills/summary.ts";
import { accounts, categories, categoryGroups } from "../db/schema.ts";
import { householdToday, readSettings } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { computeBudgetPlan } from "../repos/budget.ts";
import { searchTransactions } from "../transactions/search.ts";
import { monthField } from "./_fields.ts";

const RECENT_TRANSACTIONS = 30;

const query = z.strictObject({ month: monthField.optional() });

export const bootstrapRouter = new Hono<AppEnv>();

/** Everything a client paints on launch, in one round trip. */
bootstrapRouter.get("/", (c) => {
  const db = c.get("db");
  const settings = readSettings(db);
  const today = householdToday(db);
  const month = query.parse(c.req.query()).month ?? monthContaining(today, settings.salaryDay);
  const budget = computeBudgetPlan(db, month, today);
  const openAccounts = db.select().from(accounts).where(eq(accounts.archived, false))
    .orderBy(asc(accounts.sortOrder), asc(accounts.createdAt)).all();
  return c.json({
    settings: { ...settings, aiEnabled: c.get("config").ai.enabled },
    owner: readOwner(db),
    today,
    month,
    period: budget.period,
    accounts: withBalances(db, openAccounts),
    categoryGroups: db.select().from(categoryGroups).orderBy(asc(categoryGroups.sortOrder), asc(categoryGroups.name)).all(),
    categories: db.select().from(categories).where(eq(categories.hidden, false))
      .orderBy(asc(categories.sortOrder), asc(categories.name)).all(),
    budget,
    bills: computeBillsSummary(db, month, today, budget),
    recentTransactions: searchTransactions(db, { limit: String(RECENT_TRANSACTIONS) }).transactions,
  });
});
