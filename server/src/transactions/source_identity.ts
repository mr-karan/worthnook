import { and, eq, ne } from "drizzle-orm";

import { DomainError } from "../errors.ts";
import type { NewTransaction, Transaction } from "../db/schema.ts";
import { transactions } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { ensureCurrency } from "../ledger/currencies.ts";

/** `transactionId` names the row already holding the ref, so a retry reads it instead of booking a second spend. */
export class SourceIdentityConflictError extends DomainError {
  constructor(
    readonly accountId: string,
    readonly originRef: string,
    readonly transactionId: string,
  ) {
    super(
      `This account already records source identity ${originRef} on transaction ${transactionId}.`,
      409,
      "source_identity_conflict",
      { transactionId, accountId, originRef },
    );
  }
}

class TransactionExistsError extends DomainError {
  constructor(readonly transactionId: string) {
    super(`Transaction ${transactionId} already exists.`, 409, "transaction_exists", { transactionId });
  }
}

/** The failed insert is the check: a pre-read leaves a window a concurrent retry fits through. */
export function insertTransactionRow(tx: DbOrTx, row: NewTransaction): Transaction {
  if (row.originalCurrency) ensureCurrency(tx, row.originalCurrency);
  try {
    const inserted = tx.insert(transactions).values(row).returning().get();
    if (!inserted) throw new Error("Transaction insert returned no row");
    return inserted;
  } catch (error) {
    throw asInsertConflict(tx, row, error);
  }
}

function asInsertConflict(tx: DbOrTx, row: NewTransaction, error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  const originRef = row.originRef;
  if (typeof code !== "string" || !code.startsWith("SQLITE_CONSTRAINT")) return error;
  if (code === "SQLITE_CONSTRAINT_PRIMARYKEY") return new TransactionExistsError(row.id);
  if (originRef === null || originRef === undefined) return error;
  const holder = tx
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.accountId, row.accountId), eq(transactions.originRef, originRef)))
    .get();
  if (holder === undefined) return error;
  return new SourceIdentityConflictError(row.accountId, originRef, holder.id);
}

/** SQLite refuses writes to generated columns. */
export function writableTransaction(row: Transaction): Omit<Transaction, "planAmountCents"> {
  const { planAmountCents: _generated, ...writable } = row;
  return writable;
}

export function updateTransactionRow(tx: DbOrTx, row: Transaction): void {
  if (row.originalCurrency) ensureCurrency(tx, row.originalCurrency);
  try {
    tx.update(transactions).set(writableTransaction(row)).where(eq(transactions.id, row.id)).run();
  } catch (error) {
    if (
      !(error instanceof Error) || !("code" in error) ||
      error.code !== "SQLITE_CONSTRAINT_UNIQUE" ||
      error.message !== "UNIQUE constraint failed: transactions.origin_ref, transactions.account_id" ||
      row.originRef === null
    ) throw error;
    const holder = tx.select({ id: transactions.id }).from(transactions).where(and(
      eq(transactions.accountId, row.accountId),
      eq(transactions.originRef, row.originRef),
      ne(transactions.id, row.id),
    )).get();
    if (holder === undefined) throw error;
    throw new SourceIdentityConflictError(row.accountId, row.originRef, holder.id);
  }
}
