import { and, eq, gte, isNull, lte, ne } from "drizzle-orm";

import { accounts, transactions } from "../../db/schema.ts";
import type { Transaction } from "../../db/schema.ts";
import type { DbOrTx } from "../../repos/command.ts";
import { newId, recordCommand } from "../../repos/command.ts";
import { addDays, dayDiff, nowMs } from "../../time.ts";
import { insertTransaction } from "../authors.ts";
import { linkTransferPair, synthesiseTransferLeg } from "../transfers.ts";
import { detectCardPayment, resolveCounterpartAccount } from "./rules.ts";
import type { CardPaymentSignal } from "./rules.ts";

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
        isNull(transactions.transferGroupId),
        isNull(transactions.recurrenceId),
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

/** The row's card-payment signal and the open account it points at, or null when it does not read like one. */
function readCardPayment(db: DbOrTx, row: Transaction) {
  const accountRows = db.select().from(accounts).all();
  const account = accountRows.find((a) => a.id === row.accountId);
  const signal = account && detectCardPayment({
    payeeName: row.payeeName,
    notes: row.notes,
    amountCents: row.amountCents,
    accountKind: account.kind,
  });
  if (!signal) return null;
  return { signal, account, suggested: resolveCounterpartAccount(signal, row, accountRows.filter((a) => !a.archived)) };
}

export function cardPaymentHint(db: DbOrTx, row: Transaction): CardPaymentHint | null {
  if (row.transferGroupId || row.recurrenceId) return null;
  const read = readCardPayment(db, row);
  return read && {
    signal: read.signal,
    suggestedCounterpartAccountId: read.suggested,
    counterpartTransactionIds: read.suggested ? findUnlinkedCounterparts(db, row, read.suggested).map((r) => r.id) : [],
  };
}

type ConversionFailure = { ok: false; error: string; status: 400 | 404 | 409; candidates?: string[] };

export type ConvertToTransferResult =
  | { ok: true; primary: Transaction; mirror: Transaction; linkedExisting: boolean }
  | ConversionFailure;

function planConversion(
  db: DbOrTx,
  transactionId: string,
  counterpartAccountId: string,
  counterpartTransactionId: string | undefined,
): ConversionFailure | { ok: true; row: Transaction; counterpart: Transaction | null } {
  const row = db.select().from(transactions).where(eq(transactions.id, transactionId)).get();
  if (!row) return { ok: false, error: "Transaction not found", status: 404 };
  if (row.recurrenceId) return { ok: false, error: "This transaction already pays a bill.", status: 409 };
  if (row.accountId === counterpartAccountId) {
    return { ok: false, error: "A transfer needs two different accounts", status: 400 };
  }
  const counterpartAccount = db
    .select()
    .from(accounts)
    .where(eq(accounts.id, counterpartAccountId))
    .get();
  if (!counterpartAccount) return { ok: false, error: "Counterpart account not found", status: 404 };
  if (row.transferGroupId || row.transferAccountId) {
    return { ok: false, error: "Already a transfer", status: 400 };
  }

  const candidates = findUnlinkedCounterparts(db, row, counterpartAccountId);
  if (counterpartTransactionId) {
    const named = candidates.find((c) => c.id === counterpartTransactionId);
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

/** The synthesised mirror lets later card evidence match it; several candidates need a named one, since a guess makes duplicates. */
export function convertToTransfer(
  db: DbOrTx,
  transactionId: string,
  counterpartAccountId: string,
  options: { counterpartTransactionId?: string; changeReconciled?: boolean } = {},
): ConvertToTransferResult {
  return recordCommand(db, (tx) => {
    const plan = planConversion(tx, transactionId, counterpartAccountId, options.counterpartTransactionId);
    if (!plan.ok) return plan;
    if (plan.counterpart) {
      if (plan.row.amountCents === 0) return { ok: false, error: "Transfer amounts must be exact opposites", status: 409 };
      const linked = linkTransferPair(tx, plan.row, plan.counterpart, options.changeReconciled);
      return { ok: true, primary: linked.first, mirror: linked.second, linkedExisting: true };
    }
    const at = nowMs();
    const transferGroupId = newId();
    const primary: Transaction = {
      ...plan.row,
      categoryId: null,
      transferAccountId: counterpartAccountId,
      transferGroupId,
      updatedAt: at,
    };
    tx.update(transactions).set(primary).where(eq(transactions.id, primary.id)).run();
    const mirror = insertTransaction(tx, synthesiseTransferLeg(plan.row, { accountId: counterpartAccountId, transferGroupId, at }));
    return { ok: true, primary, mirror, linkedExisting: false };
  });
}

/** In-command only: a second command could fail after the row it converts has committed. */
export function autoConvertIfUnambiguousInCommand(tx: DbOrTx, transactionId: string): ConvertToTransferResult | null {
  const row = tx.select().from(transactions).where(eq(transactions.id, transactionId)).get();
  if (!row) return null;
  const read = readCardPayment(tx, row);
  if (!read?.suggested || read.account.archived || read.signal.confidence !== "strong") return null;
  const candidates = findUnlinkedCounterparts(tx, row, read.suggested);
  // A categorised candidate is a decision already made; leave it to the person.
  if (candidates.length > 1 || candidates.some((c) => c.categoryId !== null)) return null;
  // Linking can move a date, which a reconciled entry allows only after the person confirms.
  if (candidates.some((c) => c.reconciledAt !== null && c.date !== row.date)) return null;
  return convertToTransfer(tx, row.id, read.suggested);
}
