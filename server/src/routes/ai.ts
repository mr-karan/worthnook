import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import { Hono } from "hono";

import { askModel, askRequest, runAsk } from "../ai/ask.ts";
import { UnsupportedForeignCurrencyError } from "../ai/currency.ts";
import { parseQuickEntry, type QuickEntryContext, quickEntryRequest } from "../ai/quick_entry_parser.ts";
import { ownerConfig } from "../server_settings.ts";
import type { AppEnv } from "../app.ts";
import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import type { Db } from "../db/index.ts";
import { accounts, categories, categoryGroups, payeeCategories, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday, readSettings } from "../ledger/settings.ts";
import { normalizePayeeKey } from "../transactions/payee_memory.ts";
import { operation } from "./operation.ts";

const PAYEE_CONTEXT_LIMIT = 300;

/** Payee memory with each payee's latest spelling from the ledger, so a draft names it as the person writes it. Also every payee's key. */
function payeeMemory(db: Db): Pick<QuickEntryContext, "payees" | "payeeKeys"> {
  const memory = db.select().from(payeeCategories).orderBy(desc(payeeCategories.updatedAt)).limit(PAYEE_CONTEXT_LIMIT).all();
  if (memory.length === 0) return { payees: [], payeeKeys: new Set() };
  const spelling = new Map<string, string>();
  // max() in the select makes SQLite take the bare name from the newest row of each group.
  const named = db.select({ name: transactions.payeeName, last: sql<string>`max(${transactions.date})` }).from(transactions)
    .where(isNotNull(transactions.payeeName))
    .groupBy(sql`lower(trim(${transactions.payeeName}))`)
    .all();
  for (const { name } of named) {
    const key = normalizePayeeKey(name);
    if (key !== null && name !== null) spelling.set(key, name.trim());
  }
  const payees = memory.map((row) => ({ name: spelling.get(row.normalizedPayee) ?? row.normalizedPayee, categoryId: row.categoryId }));
  return { payees, payeeKeys: new Set(spelling.keys()) };
}

export const aiRouter = new Hono<AppEnv>();

/** A draft for a person to review; nothing is written. */
operation(aiRouter, "POST", "/parse", "parse_expense",
  "Parse text into an unsaved expense draft using the configured model.", quickEntryRequest, async (c, body) => {
  const db = c.get("db");
  const { currencyCode, minorDigits } = readSettings(db);
  const context: QuickEntryContext = {
    text: body.text,
    today: body.today ?? householdToday(db),
    minorDigits,
    currencyCode,
    accounts: db.select({ id: accounts.id, name: accounts.name, last4: accounts.last4 }).from(accounts)
      .where(eq(accounts.archived, false)).all(),
    categories: db.select({ id: categories.id, name: categories.name, isIncome: categoryGroups.isIncome }).from(categories)
      .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
      .where(and(eq(categories.hidden, false), ne(categories.groupId, canonicalCreditCardPaymentsGroupId()))).all(),
    ...payeeMemory(db),
  };
  try {
    const config = ownerConfig(db, c.get("config"));
    return c.json(await parseQuickEntry({ ...config, modelId: config.parseModelId }, context));
  } catch (error) {
    if (error instanceof UnsupportedForeignCurrencyError) {
      throw new DomainError(error.message, 422, "unsupported_currency", { currency: error.currency });
    }
    throw error;
  }
});

/** Read-only Q&A over the ledger as server-sent events: `tool`, `delta`, then one `done` or `error`. */
operation(aiRouter, "POST", "/ask", "ask",
  "Stream a read-only answer using the configured model.", askRequest, async (c, { messages }) => {
  const config = ownerConfig(c.get("db"), c.get("config"));
  const events = runAsk({
    db: c.get("db"),
    config,
    model: c.get("askModel") ?? askModel(config),
    messages,
    abortSignal: c.req.raw.signal,
  });
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await events.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(`data: ${JSON.stringify(next.value)}\n\n`));
    },
    async cancel() {
      await events.return(undefined);
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" },
  });
});
