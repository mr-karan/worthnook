import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { withBalances } from "../accounts/balances.ts";
import type { AppEnv } from "../app.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import type { Db } from "../db/index.ts";
import {
  ACCOUNT_KINDS,
  accounts,
  budgets,
  categories,
  categoryTargets,
  payeeCategories,
  recurrences,
  transactions,
} from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { createdJson, moneyField, nameField, readJson } from "./_fields.ts";

// 31 means the last day of a shorter month.
const billingDayField = z.number().int().min(1).max(31).nullable();
const last4Field = z.string().regex(/^\d{1,4}$/, "1 to 4 digits").nullable();

const createSchema = z.strictObject({
  name: nameField,
  kind: z.enum(ACCOUNT_KINDS).default("checking"),
  last4: last4Field.optional(),
  openingBalanceCents: moneyField.default(0),
  archived: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
  statementDay: billingDayField.optional(),
  paymentDueDay: billingDayField.optional(),
});

// Not `createSchema.partial()`: Zod keeps create defaults through partial(), so a sparse PATCH would reset omitted fields.
const patchSchema = z.strictObject({
  name: nameField.optional(),
  kind: z.enum(ACCOUNT_KINDS).optional(),
  last4: last4Field.optional(),
  openingBalanceCents: moneyField.optional(),
  archived: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  statementDay: billingDayField.optional(),
  paymentDueDay: billingDayField.optional(),
});

function accountWithBalance(db: Db, id: string) {
  const row = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!row) throw new DomainError(`Account not found: ${id}`, 404, "account_not_found");
  return withBalances(db, [row])[0]!;
}

export const accountsRouter = new Hono<AppEnv>();

accountsRouter.get("/", (c) => {
  const db = c.get("db");
  const rows = db.select().from(accounts).orderBy(accounts.sortOrder, accounts.createdAt).all();
  return c.json({ accounts: withBalances(db, rows) });
});

accountsRouter.get("/:id", (c) => c.json({ account: accountWithBalance(c.get("db"), c.req.param("id")) }));

accountsRouter.post("/", async (c) => {
  const db = c.get("db");
  const parsed = createSchema.parse(await readJson(c));
  const id = newId();
  recordCommand(db, (tx) => {
    tx.insert(accounts).values({
      id,
      ...parsed,
      last4: parsed.last4 ?? null,
      statementDay: parsed.statementDay ?? null,
      paymentDueDay: parsed.paymentDueDay ?? null,
    }).run();
  });
  return createdJson(c, `/api/v1/accounts/${id}`, { account: accountWithBalance(db, id) });
});

accountsRouter.patch("/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const partial = patchSchema.parse(await readJson(c));
  accountWithBalance(db, id);
  recordCommand(db, (tx) => {
    if (Object.keys(partial).length > 0) tx.update(accounts).set(partial).where(eq(accounts.id, id)).run();
  });
  return c.json({ account: accountWithBalance(db, id) });
});

/** Removes the account's rows, the other leg of each of its transfers, its bills and, for a card, its payment envelope. */
accountsRouter.delete("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  accountWithBalance(db, id);
  const ownGroups = db.select({ transferGroupId: transactions.transferGroupId }).from(transactions)
    .where(and(eq(transactions.accountId, id), isNotNull(transactions.transferGroupId)));
  const paymentCategoryId = canonicalCreditCardPaymentCategoryId(id);
  recordCommand(db, (tx) => {
    tx.delete(transactions).where(or(eq(transactions.accountId, id), inArray(transactions.transferGroupId, ownGroups))).run();
    tx.delete(recurrences).where(eq(recurrences.accountId, id)).run();
    tx.delete(budgets).where(eq(budgets.categoryId, paymentCategoryId)).run();
    tx.delete(categoryTargets).where(eq(categoryTargets.categoryId, paymentCategoryId)).run();
    tx.delete(payeeCategories).where(eq(payeeCategories.categoryId, paymentCategoryId)).run();
    tx.delete(categories).where(eq(categories.id, paymentCategoryId)).run();
    tx.delete(accounts).where(eq(accounts.id, id)).run();
  });
  return c.json({ deleted: true, id });
});
