import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";

import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import type { Db } from "../db/index.ts";
import { accounts, categories, categoryGroups, payeeCategories, transactions } from "../db/schema.ts";
import { householdToday, readSettings } from "../ledger/settings.ts";
import { normalizePayeeKey } from "../transactions/payee_memory.ts";
import type { QuickEntryContext } from "./quick_entry_parser.ts";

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

/** What reading a note or a receipt needs to know about the ledger. */
export function entryContext(db: Db, { text, today }: { text: string; today?: string }): QuickEntryContext {
  const { currencyCode, minorDigits } = readSettings(db);
  return {
    text,
    today: today ?? householdToday(db),
    minorDigits,
    currencyCode,
    accounts: db.select({ id: accounts.id, name: accounts.name, last4: accounts.last4 }).from(accounts)
      .where(eq(accounts.archived, false)).all(),
    categories: db.select({ id: categories.id, name: categories.name, isIncome: categoryGroups.isIncome }).from(categories)
      .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
      .where(and(eq(categories.hidden, false), ne(categories.groupId, canonicalCreditCardPaymentsGroupId()))).all(),
    ...payeeMemory(db),
  };
}
