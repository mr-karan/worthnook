import { and, count, eq, inArray } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { lacks } from "../auth/app_access.ts";
import { previewDueAgain } from "../bills/rollback.ts";
import { accounts, type Transaction, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { lastChangedBy } from "../ledger/stale.ts";
import { newId, recordChange } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { accessThatAdded } from "../transactions/agent_expenses.ts";
import { withAuthors } from "../transactions/authors.ts";
import { cardPaymentHint, convertToTransfer } from "../transactions/card_payments.ts";
import {
  createTransaction,
  deleteTransaction,
  deleteTransactions,
  patchTransaction,
  rowsToDelete,
  tagTransactions,
  TransactionNotFoundError,
} from "../transactions/mutations.ts";
import { searchConditions, searchTransactions, type TransactionSearchParams } from "../transactions/search.ts";
import { createTransferPair } from "../transactions/transfers.ts";
import { createdJson, list, locationField, moneyField, nameField, tagsField, textField, transactionDateField } from "./_fields.ts";
import { operation } from "./operation.ts";

const createSchema = z.strictObject({
  id: z.uuid().optional().describe("Reuse this UUID on retry. On conflict, fetch that transaction to verify the result."),
  accountId: z.string().min(1),
  categoryId: z.string().min(1).nullable().optional(),
  payeeName: nameField.nullable().optional(),
  amountCents: moneyField,
  date: transactionDateField,
  occurredAt: z.number().int().safe().nullable().optional(),
  notes: textField.nullable().optional(),
  // A person logging a row saw the money move, so omitted means cleared.
  cleared: z.boolean().default(true),
  // Set for a transfer: the server writes the mirrored leg on this account.
  transferAccountId: z.string().min(1).nullable().optional(),
  tags: tagsField.optional().describe("Labels such as a trip or a project"),
  location: locationField.nullable().optional().describe("Where the money was spent"),
});

const changeReconciledField = z.boolean().optional()
  .describe("true to change it even if it is part of a reconciled balance. Without it, that is refused with entry_reconciled. Ask the person first.");

// PATCH must not inherit POST defaults: an unrelated edit would rewrite cleared.
const patchSchema = z.strictObject({
  accountId: z.string().min(1).optional(),
  categoryId: z.string().min(1).nullable().optional(),
  payeeName: nameField.nullable().optional(),
  amountCents: moneyField.optional(),
  date: transactionDateField.optional(),
  occurredAt: z.number().int().safe().nullable().optional(),
  notes: textField.nullable().optional(),
  cleared: z.boolean().optional(),
  tags: tagsField.optional().describe("Replaces every tag. An empty list removes them."),
  location: locationField.nullable().optional(),
  changeReconciled: changeReconciledField,
  expectedUpdatedAt: z.int().optional()
    .describe("updatedAt of the version you read. If it has changed since, nothing is saved and the 409 returns the transaction as it is now. Without it, your edit replaces whatever is there."),
});

const repeated = z.union([z.string(), z.array(z.string())]).optional();
const searchQuerySchema = z.strictObject({
  query: z.string().max(512).optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  accountId: repeated,
  categoryId: repeated,
  metric: z.string().optional(),
  filterPayee: repeated,
  filterStatus: repeated,
  createdBy: repeated.describe("IDs of the people who logged them, from createdByUserId"),
  filterType: repeated,
  filterFlow: z.string().optional(),
  filterGrouping: z.string().optional(),
  excludeCategoryId: repeated,
  tag: repeated.describe("Transactions with any of these tags"),
  excludeTag: repeated,
  excludeUncategorised: z.enum(["true", "false"]).optional(),
  minAmountCents: z.string().optional(),
  maxAmountCents: z.string().optional(),
  uncategorised: z.enum(["true", "false"]).optional(),
  totals: z.enum(["register", "accounts", "spending"]).optional()
    .describe("register and accounts need both dates. spending returns only purchases and refunds, with totals by category, payee and month."),
  cursor: z.string().optional(),
  limit: z.string().optional(),
});

const convertSchema = z.strictObject({
  counterpartAccountId: z.string().min(1),
  counterpartTransactionId: z.string().min(1).optional(),
  changeReconciled: changeReconciledField,
});

function searchParams(input: z.output<typeof searchQuerySchema>): TransactionSearchParams {
  const { accountId, categoryId, filterPayee, filterStatus, filterType, excludeCategoryId, tag, excludeTag, createdBy, ...rest } = input;
  return {
    ...rest, accountIds: list(accountId), categoryIds: list(categoryId), filterPayeeNames: list(filterPayee),
    filterStatuses: list(filterStatus), filterTypes: list(filterType), excludeCategoryIds: list(excludeCategoryId),
    tags: list(tag), excludeTags: list(excludeTag), createdBy: list(createdBy),
  };
}

export const transactionsRouter = new Hono<AppEnv>();

/** Says who logged each row, but not to an app: no app may know the household's people. */
const named = (c: Context<AppEnv>, rows: Transaction[]) => c.get("app") ? rows : withAuthors(c.get("db"), rows);

// Registered before /:id so "search" is never read as an id.
operation(transactionsRouter, "GET", "/search", "search_transactions",
  "Search transactions and totals. Repeat filters to select multiple values. Pass the returned cursor for the next page.", searchQuerySchema, (c, input) => {
  const result = searchTransactions(c.get("db"), searchParams(input));
  return c.json({ ...result, transactions: named(c, result.transactions) });
});

operation(transactionsRouter, "GET", "/:id", "get_transaction",
  "Read a transaction and possible card payment match.", null, (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const row = db.select().from(transactions).where(eq(transactions.id, id)).get();
  if (!row) throw new TransactionNotFoundError(id);
  return c.json({ transaction: named(c, [row])[0], cardPayment: cardPaymentHint(db, row), addedBy: accessThatAdded(db, id) });
});

operation(transactionsRouter, "POST", "/", "create_transaction",
  "Log signed minor units (negative for spending). Set transferAccountId to create both transfer legs. Reuse the same id on retries.", createSchema, (c, parsed) => {
  const db = c.get("db");
  if (parsed.id && db.select({ id: transactions.id }).from(transactions).where(eq(transactions.id, parsed.id)).get()) {
    throw new DomainError("Transaction ID already exists. Read it before retrying.", 409, "transaction_id_conflict");
  }
  const at = nowMs();
  const row = {
    id: parsed.id ?? newId(),
    accountId: parsed.accountId,
    categoryId: parsed.categoryId ?? null,
    payeeName: parsed.payeeName ?? null,
    amountCents: parsed.amountCents,
    date: parsed.date,
    occurredAt: parsed.occurredAt ?? null,
    notes: parsed.notes ?? null,
    cleared: parsed.cleared,
    origin: "manual" as const,
    transferAccountId: parsed.transferAccountId ?? null,
    tags: parsed.tags ?? [],
    location: parsed.location ?? null,
    createdAt: at,
    updatedAt: at,
  };
  if (row.transferAccountId) {
    if (row.transferAccountId === row.accountId) {
      throw new DomainError("transferAccountId must differ from accountId", 400, "invalid_transfer");
    }
    const found = db.select({ id: accounts.id }).from(accounts)
      .where(inArray(accounts.id, [row.accountId, row.transferAccountId])).all();
    if (found.length !== 2) {
      throw new DomainError("accountId and transferAccountId must reference existing accounts", 400, "invalid_transfer");
    }
    const { value: { primary }, changeId } = recordChange(db, () => createTransferPair(db, row));
    const stored = db.select().from(transactions).where(eq(transactions.id, primary.id)).get();
    return createdJson(c, `/api/v1/transactions/${primary.id}`, { transaction: stored, changeId });
  }
  // The stored row, not the request: the card-payment classifier may turn it into a transfer leg.
  const { value: created, changeId } = recordChange(db, () => createTransaction(db, row), { transactionIds: [row.id] });
  return createdJson(c, `/api/v1/transactions/${created.id}`, { transaction: created, changeId });
});

const transactionIdsField = z.array(z.string().min(1).max(128)).min(1).max(2000)
  .refine(ids => new Set(ids).size === ids.length, "Select each transaction once.");
const bulkUpdate = z.strictObject({
  transactionIds: transactionIdsField,
  patch: patchSchema.pick({ accountId: true, categoryId: true, cleared: true, payeeName: true })
    .extend({ addTags: tagsField.optional(), removeTags: tagsField.optional() })
    .refine(fields => Object.keys(fields).length > 0, "Choose at least one field."),
  changeReconciled: changeReconciledField,
});

operation(transactionsRouter, "POST", "/bulk-update", "bulk_update_transactions",
  "Update account, category, cleared status or payee, or add and remove tags, on up to 2000 transactions together. All are saved or none are.", bulkUpdate, (c, { transactionIds, changeReconciled, patch: { addTags: add, removeTags: remove, ...patch } }) => {
    const db = c.get("db");
    const { value: rows, changeId } = recordChange(db, () => {
      if (add || remove) tagTransactions(db, inArray(transactions.id, transactionIds), { add, remove });
      return transactionIds.map(id => patchTransaction(db, id, patch, changeReconciled));
    }, { transactionIds });
    return c.json({ transactions: rows, changedCount: rows.length, changeId });
  });

operation(transactionsRouter, "POST", "/bulk-delete", "bulk_delete_transactions",
  "Delete up to 2000 transactions together, as one change, with the opposite leg of each transfer. All are deleted or none are. dueAgain lists the bills whose latest payment went.",
  z.strictObject({ transactionIds: transactionIdsField, changeReconciled: changeReconciledField }), (c, { transactionIds, changeReconciled }) => {
    const { value: { removed, dueAgain }, changeId } = recordChange(c.get("db"), (tx) => deleteTransactions(tx, transactionIds, changeReconciled));
    return c.json({ deletedCount: transactionIds.length, removedIds: removed.map((row) => row.id), changeId, ...mayReadBills(c) && { dueAgain } });
  });

operation(transactionsRouter, "POST", "/tag-matching", "tag_matching_transactions",
  "Add and remove tags on every transaction that matches a search, however many. filters are those of search_transactions. count is how many you expect: read totals.entryCount from a search with totals=register. If another number matches, nothing changes and the 409 says how many do.",
  z.strictObject({
    filters: searchQuerySchema.omit({ totals: true, cursor: true, limit: true }),
    count: z.int().min(1),
    addTags: tagsField.optional(),
    removeTags: tagsField.optional(),
  }).refine(({ addTags, removeTags }) => addTags?.length || removeTags?.length, "Choose at least one tag."), (c, { filters, count: expected, addTags: add, removeTags: remove }) => {
    const db = c.get("db");
    const { value: changedCount, changeId } = recordChange(db, (tx) => {
      const where = and(...searchConditions(tx, searchParams(filters)));
      const matching = tx.select({ count: count() }).from(transactions).where(where).get()!.count;
      if (matching !== expected) {
        throw new DomainError(`${matching} ${matching === 1 ? "transaction matches" : "transactions match"} now, not ${expected}. Nothing changed.`, 409, "count_changed", { count: matching });
      }
      return tagTransactions(tx, where, { add, remove });
    });
    return c.json({ count: expected, changedCount, changeId });
  });

operation(transactionsRouter, "PATCH", "/:id", "update_transaction",
  "Edit only the supplied transaction fields. Null clears an optional field.", patchSchema, (c, { changeReconciled, expectedUpdatedAt, ...patch }) => {
  const db = c.get("db"), id = c.req.param("id");
  const { value: transaction, changeId } = recordChange(db, (tx) => {
    const now = expectedUpdatedAt === undefined ? undefined : tx.select().from(transactions).where(eq(transactions.id, id)).get();
    if (now && now.updatedAt !== expectedUpdatedAt) {
      throw new DomainError("This entry was changed while you were editing it. Nothing was saved.", 409, "transaction_changed",
        { transaction: now, ...!c.get("app") && { changedBy: lastChangedBy(tx, "transactions", { id }) } });
    }
    return patchTransaction(db, id, patch, changeReconciled);
  }, { transactionIds: [id] });
  return c.json({ transaction, changeId });
});

operation(transactionsRouter, "GET", "/:id/delete-preview", "preview_delete_transaction",
  "See which rows deleting this transaction would remove, and which bills would be due again and when. Changes nothing.", null, (c) => {
  const db = c.get("db");
  const rows = rowsToDelete(db, [c.req.param("id")]);
  return c.json({ removedIds: rows.map((row) => row.id), dueAgain: previewDueAgain(db, rows) });
});

/** An app that cannot read bills may still delete their payments, but isn't told about the bills. */
const mayReadBills = (c: Pick<Context<AppEnv>, "get">) => {
  const app = c.get("app");
  return !app || Object.keys(lacks(app.access, ["list_bills"]) ?? { bills: "read" }).length === 0;
};

operation(transactionsRouter, "DELETE", "/:id", "delete_transaction",
  "Delete a transaction and its opposite leg for transfers. If it was a bill's latest payment, dueAgain lists the bill and its due date.",
  z.strictObject({ changeReconciled: z.enum(["true", "false"]).optional()
    .describe("true to delete it even if it is part of a reconciled balance. Without it, that is refused with entry_reconciled. Ask the person first.") }), (c, input) => {
  const id = c.req.param("id");
  const { value: { removed, dueAgain }, changeId } = recordChange(c.get("db"), (tx) => deleteTransaction(tx, id, input.changeReconciled === "true"));
  return c.json({ deleted: true, id, removedIds: removed.map((row) => row.id), changeId, ...mayReadBills(c) && { dueAgain } });
});

// A person says the row is a card payment: link the one opposite leg, else make the other leg.
operation(transactionsRouter, "POST", "/:id/convert-to-transfer", "convert_to_transfer",
  "Convert a purchase to a transfer. Link an existing counterpart or create its other leg.", convertSchema, (c, parsed) => {
  const result = convertToTransfer(c.get("db"), c.req.param("id"), parsed.counterpartAccountId,
    { counterpartTransactionId: parsed.counterpartTransactionId, changeReconciled: parsed.changeReconciled });
  if (!result.ok) {
    throw new DomainError(result.error, result.status, result.status === 404 ? "not_found" : "invalid_transfer",
      result.candidates === undefined ? undefined : { candidates: result.candidates });
  }
  return c.json({ transaction: result.primary, mirror: result.mirror, linkedExisting: result.linkedExisting });
});
