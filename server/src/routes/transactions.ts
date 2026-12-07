import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { accounts, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { cardPaymentHint, convertToTransfer } from "../transactions/card_payments.ts";
import {
  createTransaction,
  deleteTransaction,
  patchTransaction,
  TransactionNotFoundError,
} from "../transactions/mutations.ts";
import { searchTransactions, type TransactionSearchParams } from "../transactions/search.ts";
import { createTransferPair } from "../transactions/transfers.ts";
import { createdJson, moneyField, nameField, readJson, textField, transactionDateField } from "./_fields.ts";

const createSchema = z.strictObject({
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
  recurrenceId: z.string().min(1).nullable().optional(),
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
  excludeUncategorised: z.enum(["true", "false"]).optional(),
  minAmountCents: z.string().optional(),
  maxAmountCents: z.string().optional(),
  uncategorised: z.enum(["true", "false"]).optional(),
  totals: z.enum(["register", "accounts"]).optional(),
  cursor: z.string().optional(),
  limit: z.string().optional(),
});

const convertSchema = z.strictObject({
  counterpartAccountId: z.string().min(1),
  counterpartTransactionId: z.string().min(1).optional(),
});

function searchParamsFromUrl(url: string): TransactionSearchParams {
  const params = new URL(url).searchParams;
  return {
    ...Object.fromEntries(params),
    accountIds: params.getAll("accountId"),
    categoryIds: params.getAll("categoryId"),
    filterPayeeNames: params.getAll("filterPayee"),
    filterStatuses: params.getAll("filterStatus"),
    filterTypes: params.getAll("filterType"),
    excludeCategoryIds: params.getAll("excludeCategoryId"),
  };
}

export const transactionsRouter = new Hono<AppEnv>();

// Registered before /:id so "search" is never read as an id.
transactionsRouter.get("/search", (c) => {
  searchQuerySchema.parse(Object.fromEntries(
    Object.entries(c.req.queries()).map(([key, values]) => [key, values.length === 1 ? values[0] : values]),
  ));
  return c.json(searchTransactions(c.get("db"), searchParamsFromUrl(c.req.url)));
});

transactionsRouter.get("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const row = db.select().from(transactions).where(eq(transactions.id, id)).get();
  if (!row) throw new TransactionNotFoundError(id);
  return c.json({ transaction: row, cardPayment: cardPaymentHint(db, row) });
});

transactionsRouter.post("/", async (c) => {
  const db = c.get("db");
  const parsed = createSchema.parse(await readJson(c));
  const at = nowMs();
  const row = {
    id: newId(),
    accountId: parsed.accountId,
    categoryId: parsed.categoryId ?? null,
    payeeName: parsed.payeeName ?? null,
    amountCents: parsed.amountCents,
    date: parsed.date,
    occurredAt: parsed.occurredAt ?? null,
    notes: parsed.notes ?? null,
    cleared: parsed.cleared,
    origin: parsed.recurrenceId ? "recurrence" as const : "manual" as const,
    transferAccountId: parsed.transferAccountId ?? null,
    recurrenceId: parsed.recurrenceId ?? null,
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
    const { primary } = recordCommand(db, (tx) => createTransferPair(tx, row));
    const stored = db.select().from(transactions).where(eq(transactions.id, primary.id)).get();
    return createdJson(c, `/api/v1/transactions/${primary.id}`, { transaction: stored });
  }
  // The stored row, not the request: the card-payment classifier may turn it into a transfer leg.
  const created = createTransaction(db, row);
  return createdJson(c, `/api/v1/transactions/${created.id}`, { transaction: created });
});

transactionsRouter.patch("/:id", async (c) => {
  const patch = patchSchema.parse(await readJson(c));
  return c.json({ transaction: patchTransaction(c.get("db"), c.req.param("id"), patch) });
});

transactionsRouter.delete("/:id", (c) => {
  const id = c.req.param("id");
  const removed = deleteTransaction(c.get("db"), id);
  return c.json({ deleted: true, id, removedIds: removed.map((row) => row.id) });
});

// A person says the row is a card payment: link the one opposite leg, else synthesise the other leg uncleared.
transactionsRouter.post("/:id/convert-to-transfer", async (c) => {
  const parsed = convertSchema.parse(await readJson(c));
  const result = convertToTransfer(c.get("db"), c.req.param("id"), parsed.counterpartAccountId,
    { counterpartTransactionId: parsed.counterpartTransactionId });
  if (!result.ok) {
    throw new DomainError(result.error, result.status, result.status === 404 ? "not_found" : "invalid_transfer",
      result.candidates === undefined ? undefined : { candidates: result.candidates });
  }
  return c.json({ transaction: result.primary, mirror: result.mirror, linkedExisting: result.linkedExisting });
});
