import { eq, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import type { NewTransaction, Transaction } from "../db/schema.ts";
import { transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import type { DbOrTx } from "../repos/command.ts";
import { recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { autoConvertIfUnambiguousInCommand } from "./card_payments.ts";
import { learnPayeeCategory } from "./payee_memory.ts";
import { retag, tagSpelling } from "./tags.ts";
import { findSibling, propagateEdit } from "./transfers.ts";

/** Every field `PATCH /transactions/{id}` accepts. */
export type TransactionPatch = Partial<Pick<Transaction,
  "accountId" | "categoryId" | "payeeName" | "amountCents" | "date" | "occurredAt" | "notes" | "cleared" | "tags">>;

export class TransactionNotFoundError extends DomainError {
  constructor(id: string) {
    super(`Transaction not found: ${id}`, 404, "transaction_not_found");
  }
}

/** A transfer leg's account is fixed and it never carries a category; amount, date and notes mirror onto the other leg. */
export function patchTransaction(db: Db, id: string, patch: TransactionPatch): Transaction {
  return recordCommand(db, (tx) => {
    const existing = tx.select().from(transactions).where(eq(transactions.id, id)).get();
    if (!existing) throw new TransactionNotFoundError(id);
    if (typeof patch.payeeName === "string" && patch.payeeName.trim().length === 0) {
      throw new DomainError("Payee name cannot be empty", 400, "invalid_payee");
    }
    const next: Transaction = { ...existing, ...patch, updatedAt: nowMs() };
    if (patch.tags) next.tags = tagSpelling(tx, [id]).set(patch.tags);
    if (existing.recurrenceId && Math.sign(next.amountCents) !== Math.sign(existing.amountCents)) {
      throw new DomainError("A bill payment cannot change direction. Log a refund separately.", 409, "payment_direction");
    }
    if (existing.transferGroupId) {
      if (next.accountId !== existing.accountId || next.categoryId !== null) {
        throw new DomainError(
          "A transfer leg's account and category cannot change. Delete the transfer and book it again.",
          409,
          "transfer_leg_locked",
        );
      }
      tx.update(transactions).set(next).where(eq(transactions.id, id)).run();
      const sibling = findSibling(tx, existing);
      if (sibling) propagateEdit(tx, next, sibling);
      return next;
    }
    tx.update(transactions).set(next).where(eq(transactions.id, id)).run();
    if ("categoryId" in patch || "payeeName" in patch) learnPayeeCategory(tx, next.payeeName, next.categoryId);
    return next;
  }, { transactionIds: [id] });
}

/** Adds and removes tags on the rows that match in one command, and returns how many changed. */
export function tagTransactions(db: DbOrTx, where: SQL | undefined, { add = [], remove = [] }: { add?: string[]; remove?: string[] }): number {
  return recordCommand(db, (tx) => {
    const { set, spell } = tagSpelling(tx);
    const added = set(add), dropped = new Set(remove.map(spell));
    return retag(tx, where, (tags) => set([...tags.filter((tag) => !dropped.has(tag)), ...added]));
  });
}

/** One command for the insert, payee memory and card-payment conversion, so a failed POST books nothing. */
export function createTransaction(db: DbOrTx, row: NewTransaction): Transaction {
  return recordCommand(db, (tx) => {
    const inserted = tx.insert(transactions).values(row.tags?.length ? { ...row, tags: tagSpelling(tx).set(row.tags) } : row).returning().get();
    if (inserted.transferGroupId) return inserted;
    if (inserted.categoryId !== null) {
      learnPayeeCategory(tx, inserted.payeeName, inserted.categoryId);
      return inserted;
    }
    if (inserted.recurrenceId) return inserted;
    // An uncategorised card-bill payment is a transfer, not spending.
    const converted = autoConvertIfUnambiguousInCommand(tx, inserted.id);
    return converted?.ok ? converted.primary : inserted;
  }, { transactionIds: [row.id] });
}

/** Deletes the row, and its sibling when it is a transfer leg. Returns every removed row. */
export function deleteTransaction(tx: DbOrTx, id: string): Transaction[] {
  return recordCommand(tx, (inner) => {
    const existing = inner.select().from(transactions).where(eq(transactions.id, id)).get();
    if (!existing) throw new TransactionNotFoundError(id);
    const sibling = findSibling(inner, existing);
    const removed = sibling ? [existing, sibling] : [existing];
    for (const row of removed) inner.delete(transactions).where(eq(transactions.id, row.id)).run();
    return removed;
  });
}
