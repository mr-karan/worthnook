import { eq, inArray, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { insertAdjustment } from "../accounts/adjustment.ts";
import { withBalances } from "../accounts/balances.ts";
import type { AppEnv } from "../app.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import type { Db } from "../db/index.ts";
import {
  ACCOUNT_KINDS,
  accounts,
  categories,
  recurrences,
  transactions,
} from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday } from "../ledger/settings.ts";
import { saveCardEnvelope } from "../repos/budget.ts";
import { hasBudgetHistory, removeCategory } from "../repos/categories.ts";
import { newId, recordChange, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { refuseReconciled } from "../transactions/reconciled.ts";
import { createdJson, moneyField, nameField } from "./_fields.ts";
import { operation } from "./operation.ts";

// 31 means the last day of a shorter month.
const billingDayField = z.number().int().min(1).max(31).nullable();
const last4Field = z.string().regex(/^\d{1,4}$/, "1 to 4 digits").nullable();

export const createSchema = z.strictObject({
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
  adjustmentCents: moneyField.optional()
    .describe("Only when archiving an account that still holds money: the entry that brings its balance to 0, as given by the account_not_empty refusal."),
  sortOrder: z.number().int().optional(),
  statementDay: billingDayField.optional(),
  paymentDueDay: billingDayField.optional(),
});

function accountWithBalance(db: Db, id: string) {
  const row = db.select().from(accounts).where(eq(accounts.id, id)).get();
  if (!row) throw new DomainError("This account was deleted.", 404, "account_not_found");
  return withBalances(db, [row], householdToday(db))[0]!;
}

export const accountsRouter = new Hono<AppEnv>();

operation(accountsRouter, "GET", "/", "list_accounts",
  "List accounts, including archived ones, with their balances today. upcomingBalanceCents also counts entries dated later.", null, (c) => {
  const db = c.get("db");
  const rows = db.select().from(accounts).orderBy(accounts.sortOrder, accounts.createdAt).all();
  return c.json({ accounts: withBalances(db, rows, householdToday(db)) });
});

operation(accountsRouter, "GET", "/:id", "get_account",
  "Read one account with its current balance.", null, (c) => c.json({ account: accountWithBalance(c.get("db"), c.req.param("id")) }));

operation(accountsRouter, "POST", "/", "create_account",
  "Create a cash, bank or credit card account. Opening balance uses signed minor units. Send an id to retry safely.",
  createSchema.extend({ id: z.uuid().optional() }), (c, parsed) => {
  const db = c.get("db");
  const id = parsed.id ?? newId();
  recordCommand(db, (tx) => {
    // A double click or a retry finds the account it already made.
    const existing = parsed.id && tx.select().from(accounts).where(eq(accounts.id, id)).get();
    if (existing) {
      if (Object.entries(parsed).every(([field, value]) => (existing[field as keyof typeof existing] ?? null) === (value ?? null))) return;
      throw new DomainError("This account was already added. Close this and edit it instead.", 409, "account_exists");
    }
    tx.insert(accounts).values({
      ...parsed,
      id,
      last4: parsed.last4 ?? null,
      statementDay: parsed.statementDay ?? null,
      paymentDueDay: parsed.paymentDueDay ?? null,
    }).run();
    if (parsed.kind === "credit_card") saveCardEnvelope(tx, { ...parsed, id });
  });
  return createdJson(c, `/api/v1/accounts/${id}`, { account: accountWithBalance(db, id) });
});

operation(accountsRouter, "PATCH", "/:id", "update_account",
  "Edit an account or archive it without removing transactions. Its balance must be 0 to archive it, counting entries dated later.", patchSchema, (c, { adjustmentCents, ...partial }) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const { changeId } = recordChange(db, (tx) => {
    const existing = tx.select().from(accounts).where(eq(accounts.id, id)).get();
    if (!existing) throw new DomainError("Account not found", 404, "account_not_found");
    const next = { ...existing, ...partial };
    if (adjustmentCents !== undefined && (existing.archived || !next.archived)) {
      throw new DomainError("An adjustment only goes with archiving an account.", 400, "invalid_adjustment");
    }
    if (!Object.keys(partial).length) return;
    if (next.archived && !existing.archived) {
      const { upcomingBalanceCents } = withBalances(tx, [next])[0]!;
      const needed = 0 - upcomingBalanceCents;
      if ((adjustmentCents ?? 0) !== needed) {
        throw new DomainError(adjustmentCents === undefined ? "This account still holds money. Bring its balance to 0 before you archive it."
          : "This account’s balance changed. Check it and try again.", 409, "account_not_empty", { adjustmentCents: needed });
      }
      if (needed) insertAdjustment(tx, id, needed, householdToday(tx));
    }
    if (existing.kind === "credit_card" && next.kind !== "credit_card") {
      const envelopeId = canonicalCreditCardPaymentCategoryId(id);
      const used = tx.select({ id: transactions.id }).from(transactions)
        .where(or(eq(transactions.accountId, id), eq(transactions.categoryId, envelopeId))).get()
        || tx.select({ id: recurrences.id }).from(recurrences).where(eq(recurrences.categoryId, envelopeId)).get()
        || hasBudgetHistory(tx, eq(categories.id, envelopeId));
      if (used) throw new DomainError("Archive this card to preserve its payment history.", 409, "card_payment_history");
      removeCategory(tx, envelopeId);
    }
    tx.update(accounts).set(partial).where(eq(accounts.id, id)).run();
    if (next.kind === "credit_card") saveCardEnvelope(tx, next);
  });
  return c.json({ account: accountWithBalance(db, id), changeId });
});

/** Removes the account's rows, the other leg of each of its transfers, its bills and, for a card, its payment envelope. */
operation(accountsRouter, "DELETE", "/:id", "delete_account",
  "Permanently delete an account, its transactions, transfer counterparts and linked bills.",
  z.strictObject({ changeReconciled: z.enum(["true", "false"]).optional()
    .describe("true to go ahead even if it removes the other side of a transfer from a balance already reconciled in another account") }), (c, input) => {
  const db = c.get("db");
  const id = c.req.param("id");
  if (!db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, id)).get()) {
    throw new DomainError("Account not found", 404, "account_not_found");
  }
  const paymentCategoryId = canonicalCreditCardPaymentCategoryId(id);
  const { changeId } = recordChange(db, (tx) => {
    for (const leg of tx.select().from(transactions).where(eq(transactions.transferAccountId, id)).all()) {
      refuseReconciled(leg, null, input.changeReconciled === "true");
    }
    tx.delete(transactions).where(or(eq(transactions.accountId, id), eq(transactions.transferAccountId, id))).run();
    const ownedBills = tx.select({ id: recurrences.id }).from(recurrences).where(eq(recurrences.accountId, id));
    tx.update(transactions).set({ recurrenceId: null, updatedAt: nowMs() }).where(inArray(transactions.recurrenceId, ownedBills)).run();
    tx.delete(recurrences).where(eq(recurrences.accountId, id)).run();
    removeCategory(tx, paymentCategoryId);
    tx.delete(accounts).where(eq(accounts.id, id)).run();
  });
  return c.json({ deleted: true, id, changeId });
});
