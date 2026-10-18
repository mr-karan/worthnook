import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { addDays, todayInTimezone } from "../time.ts";
import { activityMetricPredicate } from "../transactions/activity_metrics.ts";
import { payeeNames } from "../transactions/payees.ts";
import { jsonError } from "../errors.ts";
import { queryParam, registerContracts } from "./_fields.ts";
import { payeeResponse } from "./_responses.ts";

export const payeesRouter = new Hono<AppEnv>();

const DEFAULT_PAYEE_LIMIT = 500;
const MAX_PAYEE_LIMIT = 1000;
const payeesQuery = z.strictObject({
  query: queryParam("Only names containing this text, any case. At most 200 characters.", { type: "string", maxLength: 200 }),
  limit: queryParam(`Names to return, most used first. 1 to ${MAX_PAYEE_LIMIT}.`, { type: "integer", minimum: 1, maximum: MAX_PAYEE_LIMIT, default: DEFAULT_PAYEE_LIMIT }),
});

payeesRouter.get("/", (c) => {
  const { query, limit: rawLimit } = payeesQuery.parse(c.req.query());
  const limit = rawLimit === undefined ? DEFAULT_PAYEE_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAYEE_LIMIT) {
    return jsonError(c, 400, "invalid_limit", `limit must be an integer from 1 to ${MAX_PAYEE_LIMIT}`);
  }
  if (query !== undefined && query.length > 200) return jsonError(c, 400, "invalid_search", "query must be at most 200 characters");
  // One past the limit says whether more names exist without counting them all.
  const rows = payeeNames(c.get("db"), { query, limit: limit + 1 });
  return c.json({ payees: rows.slice(0, limit), truncated: rows.length > limit });
});

const SUGGESTION_LIMIT = 6;
const FREQUENT_WINDOW_DAYS = 90;

type EntrySuggestion = { kind: "frequent" | "recent"; text: string; payeeName: string; accountId: string | null };

/** Starting lines for Log expense from the person's own spending: frequent is a payee and account used together twice in 90 days, recent is a payee from the newest spending. The text is a line the Quick Entry parser reads. */
function entrySuggestions(db: Db, today: string): EntrySuggestion[] {
  const spending = and(activityMetricPredicate("gross"), isNotNull(transactions.payeeName),
    sql`trim(${transactions.payeeName}) <> ''`, eq(accounts.archived, false));
  const frequent = db.select({
    payeeName: sql<string>`trim(${transactions.payeeName})`,
    accountId: transactions.accountId,
    accountName: accounts.name,
    // max() makes SQLite take the bare columns from the newest row, so the
    // newest spelling of a payee names the suggestion.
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

payeesRouter.get("/suggestions", (c) => {
  const today = todayInTimezone(c.get("config").timezone);
  return c.json({ suggestions: entrySuggestions(c.get("db"), today) });
});

const entrySuggestionResponse = z.object({
  kind: z.enum(["frequent", "recent"]).describe("frequent: a payee and account used together at least twice in 90 days. recent: a payee from the newest spending."),
  text: z.string().describe("A Quick Entry line without an amount."),
  payeeName: z.string(),
  accountId: z.string().nullable(),
}).meta({ id: "EntrySuggestion" });

registerContracts("/api/v1/payees", {
  "GET /": { summary: "List payees", query: payeesQuery,
    description: `Distinct payee names transactions write, most used first, at most limit (default ${DEFAULT_PAYEE_LIMIT}). truncated is true when more names exist; send query to find a rarer one.`,
    responses: { 200: z.object({ payees: z.array(payeeResponse), truncated: z.boolean().describe("More names match than this page holds.") }) },
    errors: { 400: { description: "limit is outside its range, query is too long, or a key is unknown.", codes: ["invalid_limit", "invalid_search", "validation_failed"] } } },
  "GET /suggestions": { summary: "Suggest Log expense lines",
    description: "Returns at most six starting lines from counted spending: frequent payee and account pairs first, then recent payees. Transfers, refunds and archived accounts are left out.",
    responses: { 200: z.object({ suggestions: z.array(entrySuggestionResponse) }) } },
});
