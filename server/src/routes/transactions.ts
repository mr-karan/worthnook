import { and, count, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { accounts, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { newId, recordChange } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { accessThatAdded } from "../transactions/agent_expenses.ts";
import { cardPaymentHint, convertToTransfer } from "../transactions/card_payments.ts";
import {
  createTransaction,
  deleteTransaction,
  patchTransaction,
  tagTransactions,
  TransactionNotFoundError,
} from "../transactions/mutations.ts";
import { searchConditions, searchTransactions, type TransactionSearchParams } from "../transactions/search.ts";
import { createTransferPair } from "../transactions/transfers.ts";
import { createdJson, list, moneyField, nameField, tagsField, textField, transactionDateField } from "./_fields.ts";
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
});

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
});

function searchParams(input: z.output<typeof searchQuerySchema>): TransactionSearchParams {
  const { accountId, categoryId, filterPayee, filterStatus, filterType, excludeCategoryId, tag, excludeTag, ...rest } = input;
  return {
    ...rest, accountIds: list(accountId), categoryIds: list(categoryId), filterPayeeNames: list(filterPayee),
    filterStatuses: list(filterStatus), filterTypes: list(filterType), excludeCategoryIds: list(excludeCategoryId),
    tags: list(tag), excludeTags: list(excludeTag),
  };
}

export const transactionsRouter = new Hono<AppEnv>();

// Registered before /:id so "search" is never read as an id.
operation(transactionsRouter, "GET", "/search", "search_transactions",
  "Search transactions and totals. Repeat filters to select multiple values. Pass the returned cursor for the next page.", searchQuerySchema, (c, input) => {
  return c.json(searchTransactions(c.get("db"), searchParams(input)));
});

operation(transactionsRouter, "GET", "/:id", "get_transaction",
  "Read a transaction and possible card payment match.", null, (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const row = db.select().from(transactions).where(eq(transactions.id, id)).get();
  if (!row) throw new TransactionNotFoundError(id);
  return c.json({ transaction: row, cardPayment: cardPaymentHint(db, row), addedBy: accessThatAdded(db, id) });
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
    const { primary } = createTransferPair(db, row);
    const stored = db.select().from(transactions).where(eq(transactions.id, primary.id)).get();
    return createdJson(c, `/api/v1/transactions/${primary.id}`, { transaction: stored });
  }
  // The stored row, not the request: the card-payment classifier may turn it into a transfer leg.
  const created = createTransaction(db, row);
  return createdJson(c, `/api/v1/transactions/${created.id}`, { transaction: created });
});

const bulkUpdate = z.strictObject({
  transactionIds: z.array(z.string().min(1).max(128)).min(1).max(200)
    .refine(ids => new Set(ids).size === ids.length, "Select each transaction once."),
  patch: patchSchema.pick({ categoryId: true, cleared: true, payeeName: true })
    .extend({ addTags: tagsField.optional(), removeTags: tagsField.optional() })
    .refine(fields => Object.keys(fields).length > 0, "Choose at least one field."),
});

operation(transactionsRouter, "POST", "/bulk-update", "bulk_update_transactions",
  "Update category, cleared status or payee, or add and remove tags, on up to 200 transactions together.", bulkUpdate, (c, { transactionIds, patch: { addTags: add, removeTags: remove, ...patch } }) => {
    const db = c.get("db");
    const { value: rows, changeId } = recordChange(db, () => {
      if (add || remove) tagTransactions(db, inArray(transactions.id, transactionIds), { add, remove });
      return transactionIds.map(id => patchTransaction(db, id, patch));
    }, { transactionIds });
    return c.json({ transactions: rows, changedCount: rows.length, changeId });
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
  "Edit only the supplied transaction fields. Null clears an optional field.", patchSchema, (c, patch) => {
  return c.json({ transaction: patchTransaction(c.get("db"), c.req.param("id"), patch) });
});

operation(transactionsRouter, "DELETE", "/:id", "delete_transaction",
  "Delete a transaction and its opposite leg for transfers.", null, (c) => {
  const id = c.req.param("id");
  const { value: removed, changeId } = recordChange(c.get("db"), (tx) => deleteTransaction(tx, id));
  return c.json({ deleted: true, id, removedIds: removed.map((row) => row.id), changeId });
});

// A person says the row is a card payment: link the one opposite leg, else synthesise the other leg uncleared.
operation(transactionsRouter, "POST", "/:id/convert-to-transfer", "convert_to_transfer",
  "Convert a purchase to a transfer. Link an existing counterpart or create its other leg.", convertSchema, (c, parsed) => {
  const result = convertToTransfer(c.get("db"), c.req.param("id"), parsed.counterpartAccountId,
    { counterpartTransactionId: parsed.counterpartTransactionId });
  if (!result.ok) {
    throw new DomainError(result.error, result.status, result.status === 404 ? "not_found" : "invalid_transfer",
      result.candidates === undefined ? undefined : { candidates: result.candidates });
  }
  return c.json({ transaction: result.primary, mirror: result.mirror, linkedExisting: result.linkedExisting });
});
