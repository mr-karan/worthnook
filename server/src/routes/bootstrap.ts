import { createHash } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { withBalances } from "../accounts/balances.ts";
import type { AppEnv } from "../app.ts";
import { readOwner, type User } from "../auth/owner.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import { planAndBills } from "../bills/summary.ts";
import { accounts, bootstrapReceipts, categories, categoryGroups, settings as ledgerSettings } from "../db/schema.ts";
import { householdToday, readSettings, SETTINGS_ID } from "../ledger/settings.ts";
import { ownerConfig } from "../server_settings.ts";
import { monthContaining } from "../month.ts";
import { withAuthors } from "../transactions/authors.ts";
import { searchTransactions } from "../transactions/search.ts";
import { monthField } from "./_fields.ts";
import { operation } from "./operation.ts";
import { insertBill } from "../bills/bills.ts";
import type { Db } from "../db/index.ts";
import { DomainError } from "../errors.ts";
import { assignBudget, saveCardEnvelope } from "../repos/budget.ts";
import { setCategoryTarget } from "../repos/budget_targets.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { createSchema as account } from "./accounts.ts";
import { createSchema as bill } from "./bills.ts";
import { targetSchema } from "./budget.ts";
import { categoryCreateSchema, groupCreateSchema, requireUserGroup } from "./categories.ts";
import { patchBody as settingsPatch } from "./settings.ts";

const RECENT_TRANSACTIONS = 30;

const query = z.strictObject({ month: monthField.optional() });

export const bootstrapRouter = new Hono<AppEnv>();

/** Everything a client paints on launch, in one round trip. */
operation(bootstrapRouter, "GET", "/", "bootstrap",
  "Get the budget, bills, accounts, categories and recent transactions in one request.", query, (c, input) =>
    c.json(bootstrap(c.get("db"), ownerConfig(c.get("db"), c.get("config")).ai.enabled, c.get("session")?.user, input.month)));

function bootstrap(db: Db, aiEnabled: boolean, user?: User, requested?: string) {
  const settings = readSettings(db);
  const today = householdToday(db);
  const month = requested ?? monthContaining(today, settings.salaryDay);
  const { budget, bills } = planAndBills(db, month, today);
  const listCategories = (hidden: boolean) => db.select().from(categories).where(eq(categories.hidden, hidden))
    .orderBy(asc(categories.sortOrder), asc(categories.name)).all();
  const openAccounts = db.select().from(accounts).where(eq(accounts.archived, false))
    .orderBy(asc(accounts.sortOrder), asc(accounts.createdAt)).all();
  return {
    settings: { ...settings, aiEnabled },
    owner: readOwner(db),
    ...(user ? { user } : {}),
    today,
    month,
    period: budget.period,
    accounts: withBalances(db, openAccounts, today),
    // Which card each payment category pays. Apps with only the plan never see this reply.
    cardCategories: Object.fromEntries(openAccounts.filter(row => row.kind === "credit_card")
      .map(row => [canonicalCreditCardPaymentCategoryId(row.id), row.id])),
    categoryGroups: db.select().from(categoryGroups).orderBy(asc(categoryGroups.sortOrder), asc(categoryGroups.name)).all(),
    categories: listCategories(false),
    // For the names of past entries. Nothing new should be filed under them.
    hiddenCategories: listCategories(true),
    budget,
    bills,
    recentTransactions: withAuthors(db, searchTransactions(db, { limit: String(RECENT_TRANSACTIONS) }).transactions),
  };
}

const key = z.string().trim().min(1).max(64);
const existing = z.string().min(1).max(128).optional();
const categoryRef = { categoryId: existing, categoryKey: key.optional() };
const inputSchema = z.strictObject({
  id: z.uuid().describe("Use the same request UUID and body for retries."),
  month: monthField.optional(),
  settings: settingsPatch.optional(),
  accounts: z.array(account.extend({ key })).max(200).default([]),
  categoryGroups: z.array(groupCreateSchema.safeExtend({ key })).max(200).default([]),
  categories: z.array(categoryCreateSchema.extend({
    key, groupId: existing, groupKey: key.optional(), target: targetSchema.optional(),
  })).max(500).default([]),
  assignments: z.array(z.strictObject({ ...categoryRef, assignedCents: z.int() })).max(500).default([]),
  bills: z.array(bill.extend({ key, accountId: existing, accountKey: key.optional(), ...categoryRef })).max(200).default([]),
});

function allocate(rows: { key: string }[]) {
  const ids = new Map(rows.map(row => [row.key, newId()]));
  if (ids.size !== rows.length) throw new DomainError("Use distinct keys in each list.", 400, "duplicate_key");
  return ids;
}

function resolve(ids: Map<string, string>, key?: string, id?: string) {
  if (id && !key) return id;
  const value = key && !id && ids.get(key);
  if (!value) throw new DomainError("Supply one known key or existing ID per reference.", 400, "invalid_reference");
  return value;
}

function applyBootstrap(db: Db, input: z.output<typeof inputSchema>) {
  const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return recordCommand(db, tx => {
    const saved = tx.select().from(bootstrapReceipts).where(eq(bootstrapReceipts.id, input.id)).get();
    if (saved) {
      if (saved.requestHash !== requestHash) throw new DomainError("Request ID already used with different data.", 409, "bootstrap_conflict");
      return { ids: saved.ids, month: saved.month };
    }
    if (input.settings) tx.update(ledgerSettings).set({ ...input.settings, updatedAt: Date.now() })
      .where(eq(ledgerSettings.id, SETTINGS_ID)).run();
    const month = input.month ?? monthContaining(householdToday(db), readSettings(db).salaryDay);
    const accountIds = allocate(input.accounts);
    const groupIds = allocate(input.categoryGroups);
    const categoryIds = allocate(input.categories);
    for (const { key, ...fields } of input.accounts) {
      const row = { id: accountIds.get(key)!, ...fields };
      tx.insert(accounts).values(row).run();
      if (row.kind === "credit_card") saveCardEnvelope(tx, row);
    }
    for (const { key, ...fields } of input.categoryGroups) {
      tx.insert(categoryGroups).values({ id: groupIds.get(key)!, ...fields }).run();
    }
    for (const { key, groupKey, groupId, target, ...fields } of input.categories) {
      const id = categoryIds.get(key)!;
      const group = resolve(groupIds, groupKey, groupId);
      requireUserGroup(group);
      tx.insert(categories).values({ id, groupId: group, ...fields }).run();
      if (target) setCategoryTarget(db, id, target);
    }
    const assigned = new Set<string>();
    for (const row of input.assignments) {
      const categoryId = resolve(categoryIds, row.categoryKey, row.categoryId);
      if (assigned.has(categoryId)) throw new DomainError("Set each assignment once.", 400, "duplicate_assignment");
      assigned.add(categoryId);
      assignBudget(db, { categoryId, month, assignedCents: row.assignedCents });
    }
    const billIds = new Map<string, string>();
    for (const { key, accountKey, accountId, categoryKey, categoryId, ...fields } of input.bills) {
      if (billIds.has(key)) throw new DomainError("Use distinct bill keys.", 400, "duplicate_key");
      billIds.set(key, insertBill(tx, {
        ...fields, accountId: resolve(accountIds, accountKey, accountId),
        categoryId: categoryKey || categoryId ? resolve(categoryIds, categoryKey, categoryId) : null,
      }));
    }
    const ids = { accounts: Object.fromEntries(accountIds), categoryGroups: Object.fromEntries(groupIds),
      categories: Object.fromEntries(categoryIds), bills: Object.fromEntries(billIds) };
    tx.insert(bootstrapReceipts).values({ id: input.id, requestHash, ids, month }).run();
    return { ids, month };
  });
}

operation(bootstrapRouter, "POST", "/apply", "bootstrap_ledger",
  "Create a household plan atomically. Use local keys to link new rows or IDs for existing rows. Retry with the same UUID and body.",
  inputSchema, (c, input) => {
    const db = c.get("db");
    const { ids, month } = applyBootstrap(db, input);
    return c.json({ ids, bootstrap: bootstrap(db, c.get("config").ai.enabled, c.get("session")?.user, month) });
  });
