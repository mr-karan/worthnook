import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday } from "../ledger/settings.ts";
import { addDays } from "../time.ts";
import { outgoingPayment } from "../transactions/activity_metrics.ts";
import { rememberedCategory } from "../transactions/payee_memory.ts";
import { payeeNames } from "../transactions/payees.ts";
import { operation } from "./operation.ts";

export const payeesRouter = new Hono<AppEnv>();

const DEFAULT_PAYEE_LIMIT = 500;
const MAX_PAYEE_LIMIT = 1000;
const payeesQuery = z.strictObject({
  query: z.string().max(200).optional(),
  limit: z.string().optional(),
});

operation(payeesRouter, "GET", "/", "list_payees",
  "Find payee names by text. Limit is 1 to 1000.", payeesQuery, (c, { query, limit: rawLimit }) => {
  const limit = rawLimit === undefined ? DEFAULT_PAYEE_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAYEE_LIMIT) {
    throw new DomainError(`limit must be an integer from 1 to ${MAX_PAYEE_LIMIT}`, 400, "invalid_limit");
  }
  // One past the limit says whether more names exist without counting them all.
  const rows = payeeNames(c.get("db"), { query, limit: limit + 1 });
  return c.json({ payees: rows.slice(0, limit), truncated: rows.length > limit });
});

operation(payeesRouter, "GET", "/category", "payee_category",
  "Get the category last used for a payee, to suggest for a new expense. Null when there is none to suggest.",
  z.strictObject({ payee: z.string().trim().min(1).max(200) }), (c, { payee }) =>
    c.json({ categoryId: rememberedCategory(c.get("db"), payee) }));

const SUGGESTION_LIMIT = 6;
const FREQUENT_WINDOW_DAYS = 90;

type EntrySuggestion = { kind: "frequent" | "recent"; text: string; payeeName: string; accountId: string | null };

/** Starting lines for Log expense from the person's own spending: frequent is a payee and account used together twice in 90 days, recent is a payee from the newest spending. The text is a line the Quick Entry parser reads. */
function entrySuggestions(db: Db, today: string): EntrySuggestion[] {
  const spending = and(outgoingPayment, isNotNull(transactions.payeeName),
    sql`trim(${transactions.payeeName}) <> ''`, eq(accounts.archived, false));
  const frequent = db.select({
    payeeName: sql<string>`trim(${transactions.payeeName})`,
    accountId: transactions.accountId,
    accountName: accounts.name,
    // max() makes SQLite take bare columns from the newest row, so the newest spelling names the suggestion.
    lastDate: sql<string>`max(${transactions.date})`,
  }).from(transactions).innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(spending, gte(transactions.date, addDays(today, -FREQUENT_WINDOW_DAYS))))
    .groupBy(sql`lower(trim(${transactions.payeeName}))`, transactions.accountId)
    .having(sql`count(*) >= 2`)
    .orderBy(sql`count(*) desc`, sql`max(${transactions.date}) desc`)
    .limit(SUGGESTION_LIMIT).all();
  const recent = db.select({ payeeName: sql<string>`trim(${transactions.payeeName})`, lastDate: sql<string>`max(${transactions.date})` })
    .from(transactions).innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(spending)
    .groupBy(sql`lower(trim(${transactions.payeeName}))`)
    .orderBy(desc(sql`max(${transactions.date})`), desc(sql`max(coalesce(${transactions.occurredAt}, ${transactions.createdAt}))`))
    .limit(SUGGESTION_LIMIT).all();

  const seen = new Set<string>();
  const out: EntrySuggestion[] = [];
  for (const row of frequent) {
    const key = row.payeeName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: "frequent", text: `${row.payeeName} ${row.accountName}`, payeeName: row.payeeName, accountId: row.accountId });
  }
  for (const row of recent) {
    const key = row.payeeName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind: "recent", text: row.payeeName, payeeName: row.payeeName, accountId: null });
  }
  return out.slice(0, SUGGESTION_LIMIT);
}

operation(payeesRouter, "GET", "/suggestions", "entry_suggestions",
  "Get frequent and recent expense suggestions.", null, (c) => {
  const db = c.get("db");
  return c.json({ suggestions: entrySuggestions(db, householdToday(db)) });
});
