import { and, eq, gte, lte, ne } from "drizzle-orm";

import { accounts, transactions } from "../../db/schema.ts";
import type { NewTransaction, Transaction } from "../../db/schema.ts";
import { writableTransaction } from "../source_identity.ts";
import type { DbOrTx } from "../../repos/command.ts";
import { newId, recordCommand } from "../../repos/command.ts";
import { addDays, dayDiff, nowMs } from "../../time.ts";
import {
  linkExistingTransferPair,
  synthesiseTransferLeg,
} from "../transfers.ts";
import { ordinaryUnlinked } from "../predicates.ts";
import { detectCardPayment, resolveCounterpartAccount } from "./rules.ts";
import type { AccountLite, CardPaymentSignal } from "./rules.ts";

const COUNTERPART_WINDOW_DAYS = 3;

function findUnlinkedCounterparts(
  db: DbOrTx,
  row: Pick<Transaction, "id" | "accountId" | "amountCents" | "date">,
  counterpartAccountId: string,
): Transaction[] {
  const from = addDays(row.date, -COUNTERPART_WINDOW_DAYS);
  const to = addDays(row.date, COUNTERPART_WINDOW_DAYS);
  return db
    .select()
    .from(transactions)
    .where(
      and(
        ne(transactions.id, row.id),
        eq(transactions.accountId, counterpartAccountId),
        eq(transactions.amountCents, -row.amountCents),
        gte(transactions.date, from),
        lte(transactions.date, to),
        ordinaryUnlinked(),
      ),
    )
    .all()
    .sort((a, b) => Math.abs(dayDiff(a.date, row.date)) - Math.abs(dayDiff(b.date, row.date)));
}

/** What the row detail offers: set when an unlinked row reads like a card payment, so the person can convert it. */
export interface CardPaymentHint {
  signal: CardPaymentSignal;
  suggestedCounterpartAccountId: string | null;
  counterpartTransactionIds: string[];
}

export function cardPaymentHint(db: DbOrTx, row: Transaction): CardPaymentHint | null {
  if (row.transferGroupId || row.transferAccountId || row.origin === "reconcile") return null;
  const accountRows = db.select().from(accounts).all();
  const account = accountRows.find((a) => a.id === row.accountId);
  if (!account) return null;
  const signal = detectCardPayment({
    payeeName: row.payeeName,
    notes: row.notes,
    amountCents: row.amountCents,
    accountKind: account.kind,
  });
  if (!signal) return null;
  const lite: AccountLite[] = accountRows
    .filter((a) => !a.archived)
    .map((a) => ({ id: a.id, name: a.name, kind: a.kind }));
  const suggested = resolveCounterpartAccount(signal, row, lite);
  return {
    signal,
    suggestedCounterpartAccountId: suggested,
    counterpartTransactionIds: suggested ? findUnlinkedCounterparts(db, row, suggested).map((r) => r.id) : [],
  };
}

export type ConvertToTransferResult =
  | { ok: true; primary: Transaction; mirror: Transaction; linkedExisting: boolean }
  | { ok: false; error: string; status: 400 | 404 | 409; candidates?: string[] };

type ConversionPlan =
  | { ok: true; row: Transaction; counterpart: Transaction | null }
  | { ok: false; error: string; status: 400 | 404 | 409; candidates?: string[] };

function planConversion(
  db: DbOrTx,
  transactionId: string,
  counterpartAccountId: string,
  options: { counterpartTransactionId?: string },
): ConversionPlan {
  const row = db.select().from(transactions).where(eq(transactions.id, transactionId)).get();
  if (!row) return { ok: false, error: "Transaction not found", status: 404 };
  if (row.accountId === counterpartAccountId) {
    return { ok: false, error: "A transfer needs two different accounts", status: 400 };
  }
  const counterpartAccount = db
    .select()
    .from(accounts)
    .where(eq(accounts.id, counterpartAccountId))
    .get();
  if (!counterpartAccount) return { ok: false, error: "Counterpart account not found", status: 404 };
  if (row.reconciled) {
    return { ok: false, error: "Reconciled rows keep their account and category; unreconcile first", status: 409 };
  }
  if (row.transferGroupId || row.transferAccountId) {
    return { ok: false, error: "Already a transfer", status: 400 };
  }

  const candidates = findUnlinkedCounterparts(db, row, counterpartAccountId);
  if (options.counterpartTransactionId) {
    const named = candidates.find((c) => c.id === options.counterpartTransactionId);
    if (!named) {
      return { ok: false, error: "Named counterpart is not an unlinked opposite leg within three days", status: 400 };
    }
    return { ok: true, row, counterpart: named };
  }
  if (candidates.length > 1) {
    return {
      ok: false,
      error: "Several rows could be the other leg; choose one",
      status: 409,
      candidates: candidates.map((c) => c.id),
    };
  }
  return { ok: true, row, counterpart: candidates[0] ?? null };
}

function writeRows(tx: DbOrTx, updated: Transaction[], inserted: NewTransaction[]): void {
  for (const row of updated) {
    tx.update(transactions).set(writableTransaction(row)).where(eq(transactions.id, row.id)).run();
  }
  for (const row of inserted) {
    tx.insert(transactions).values(row).run();
  }
}

/**
 * A synthesised mirror lets later card evidence match it instead of becoming a second row.
 * Several candidate legs need a named one: guessing between equal amounts makes duplicates.
 */
export function convertToTransfer(
  db: DbOrTx,
  transactionId: string,
  counterpartAccountId: string,
  options: { counterpartTransactionId?: string } = {},
): ConvertToTransferResult {
  return recordCommand(db, (tx) => convertToTransferInCommand(tx, transactionId, counterpartAccountId, options));
}

function convertToTransferInCommand(
  tx: DbOrTx,
  transactionId: string,
  counterpartAccountId: string,
  options: { counterpartTransactionId?: string } = {},
): ConvertToTransferResult {
  const plan = planConversion(tx, transactionId, counterpartAccountId, options);
  if (!plan.ok) return plan;
  if (plan.counterpart) {
    const linked = linkExistingTransferPair(tx, plan.row.id, plan.counterpart.id);
    if (!linked.ok) return { ok: false, error: linked.error, status: 409 };
    return { ok: true, primary: linked.first, mirror: linked.second, linkedExisting: true };
  }
  const at = nowMs();
  const groupId = newId();
  const primary: Transaction = {
    ...plan.row,
    categoryId: null,
    transferAccountId: counterpartAccountId,
    transferGroupId: groupId,
    updatedAt: at,
  };
  const mirror = synthesiseTransferLeg(plan.row, {
    accountId: counterpartAccountId,
    transferGroupId: groupId,
    at,
  });
  writeRows(tx, [primary], [mirror]);
  const stored = tx.select().from(transactions).where(eq(transactions.id, mirror.id)).get();
  if (!stored) throw new Error("Synthesised transfer leg was not stored");
  return { ok: true, primary, mirror: stored, linkedExisting: false };
}

/** In-command only: a second command could fail after the row it converts has committed. */
export function autoConvertIfUnambiguousInCommand(
  tx: DbOrTx,
  transactionId: string,
): ConvertToTransferResult | null {
  const row = tx.select().from(transactions).where(eq(transactions.id, transactionId)).get();
  if (!row) return null;
  const counterpartAccountId = unambiguousCounterpart(tx, row);
  if (!counterpartAccountId) return null;
  const result = convertToTransfer(tx, transactionId, counterpartAccountId);
  return result.ok ? result : null;
}

export function unambiguousCounterpart(
  db: DbOrTx,
  row: Pick<Transaction, "id" | "accountId" | "payeeName" | "notes" | "amountCents" | "date">,
): string | null {
  const accountRows = db.select().from(accounts).where(eq(accounts.archived, false)).all();
  const account = accountRows.find((a) => a.id === row.accountId);
  if (!account) return null;
  const signal = detectCardPayment({
    payeeName: row.payeeName,
    notes: row.notes,
    amountCents: row.amountCents,
    accountKind: account.kind,
  });
  if (!signal || signal.confidence !== "strong") return null;
  const counterpartAccountId = resolveCounterpartAccount(signal, row, accountRows);
  if (!counterpartAccountId) return null;
  const candidates = findUnlinkedCounterparts(db, row, counterpartAccountId);
  if (candidates.length > 1) return null;
  // A categorised candidate is a decision already made; leave it to the person.
  if (candidates.some((c) => c.categoryId !== null)) return null;
  return counterpartAccountId;
}
