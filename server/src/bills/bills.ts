import { asc, desc, eq } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, categories, type Recurrence, recurrences, type Transaction, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { type DbOrTx, newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { createTransaction, TransactionNotFoundError } from "../transactions/mutations.ts";
import { anchorFor, stepDue } from "./schedule.ts";

export interface BillView extends Recurrence {
  accountName: string;
  categoryName: string | null;
}

export type BillInput = Omit<Recurrence, "id" | "anchorDay" | "createdAt" | "updatedAt"> & { anchorDay?: number | null };
export type BillPatch = Partial<BillInput>;

export class BillNotFoundError extends DomainError {
  constructor(id: string) {
    super(`Bill not found: ${id}`, 404, "bill_not_found");
  }
}

function billViews(db: DbOrTx, id?: string): BillView[] {
  return db.select({ bill: recurrences, accountName: accounts.name, categoryName: categories.name })
    .from(recurrences)
    .innerJoin(accounts, eq(accounts.id, recurrences.accountId))
    .leftJoin(categories, eq(categories.id, recurrences.categoryId))
    .where(id === undefined ? undefined : eq(recurrences.id, id))
    .orderBy(desc(recurrences.active), asc(recurrences.nextDueDate), asc(recurrences.name), asc(recurrences.id))
    .all()
    .map((row) => ({ ...row.bill, accountName: row.accountName, categoryName: row.categoryName }));
}

/** Active first, then soonest due, then by name. */
export function listBills(db: DbOrTx): BillView[] {
  return billViews(db);
}

export function readBill(db: DbOrTx, id: string): BillView {
  const view = billViews(db, id)[0];
  if (!view) throw new BillNotFoundError(id);
  return view;
}

/** Missing account or category references fail the command's projection check as a 422, so the view is read after it. */
export function createBill(db: Db, input: BillInput): BillView {
  const at = nowMs();
  const id = newId();
  recordCommand(db, (tx) => {
    tx.insert(recurrences).values({
      ...input,
      id,
      anchorDay: anchorFor(input.cadence, input.nextDueDate, input.anchorDay),
      createdAt: at,
      updatedAt: at,
    }).run();
  });
  return readBill(db, id);
}

/** A new due date re-derives the anchor unless the patch names one. */
export function updateBill(db: Db, id: string, patch: BillPatch): BillView {
  recordCommand(db, (tx) => {
    const existing = tx.select().from(recurrences).where(eq(recurrences.id, id)).get();
    if (!existing) throw new BillNotFoundError(id);
    const cadence = patch.cadence ?? existing.cadence;
    const nextDueDate = patch.nextDueDate ?? existing.nextDueDate;
    const anchorDay = "anchorDay" in patch ? patch.anchorDay : "nextDueDate" in patch ? null : existing.anchorDay;
    tx.update(recurrences).set({
      ...patch,
      anchorDay: anchorFor(cadence, nextDueDate, anchorDay),
      updatedAt: nowMs(),
    }).where(eq(recurrences.id, id)).run();
  });
  return readBill(db, id);
}

/** Booked rows keep their history; only their link to the bill goes. */
export function deleteBill(db: Db, id: string): void {
  recordCommand(db, (tx) => {
    if (!tx.select({ id: recurrences.id }).from(recurrences).where(eq(recurrences.id, id)).get()) throw new BillNotFoundError(id);
    tx.update(transactions).set({ recurrenceId: null, updatedAt: nowMs() }).where(eq(transactions.recurrenceId, id)).run();
    tx.delete(recurrences).where(eq(recurrences.id, id)).run();
  });
}

export type MarkPaid =
  | { kind: "link"; transactionId: string }
  | { kind: "book"; id?: string; date: string; amountCents?: number; accountId?: string; notes?: string | null };

export interface MarkPaidResult {
  bill: BillView;
  transaction: Transaction;
  /** False when a retry found the payment already recorded. */
  created: boolean;
}

/**
 * Records one payment of the bill's oldest unpaid occurrence and advances `nextDueDate` one step,
 * atomically. Linking a row already linked to this bill, or retrying with a booked `id`, changes nothing.
 */
export function markBillPaid(db: Db, billId: string, input: MarkPaid): MarkPaidResult {
  return recordCommand(db, (tx) => {
    const bill = readBill(tx, billId);
    const existingId = input.kind === "link" ? input.transactionId : input.id;
    const existing = existingId === undefined
      ? undefined
      : tx.select().from(transactions).where(eq(transactions.id, existingId)).get();

    if (existing?.recurrenceId === bill.id) return { bill, transaction: existing, created: false };
    if (existing && input.kind === "book") {
      throw new DomainError(`Transaction ${existing.id} already exists and is not this bill's payment`, 409, "transaction_id_conflict");
    }
    if (input.kind === "link" && !existing) throw new TransactionNotFoundError(input.transactionId);
    if (existing?.recurrenceId) {
      throw new DomainError(`Transaction ${existing.id} already pays another bill`, 409, "transaction_linked_elsewhere");
    }

    let transaction: Transaction;
    if (existing) {
      transaction = { ...existing, recurrenceId: bill.id, updatedAt: nowMs() };
      tx.update(transactions).set({ recurrenceId: bill.id, updatedAt: transaction.updatedAt })
        .where(eq(transactions.id, existing.id)).run();
    } else {
      const book = input as Extract<MarkPaid, { kind: "book" }>;
      if (book.amountCents !== undefined && Math.sign(book.amountCents) !== Math.sign(bill.amountCents)) {
        throw new DomainError("amountCents must have the bill's sign: negative for a bill you pay", 400, "invalid_amount");
      }
      const at = nowMs();
      transaction = createTransaction(tx, {
        id: book.id ?? newId(),
        accountId: book.accountId ?? bill.accountId,
        categoryId: bill.categoryId,
        payeeName: bill.payeeName ?? bill.name,
        amountCents: book.amountCents ?? bill.amountCents,
        date: book.date,
        notes: book.notes === undefined ? bill.notes : book.notes,
        cleared: true,
        origin: "recurrence",
        recurrenceId: bill.id,
        createdAt: at,
        updatedAt: at,
      });
    }
    tx.update(recurrences).set({ nextDueDate: stepDue(bill, bill.nextDueDate), updatedAt: nowMs() })
      .where(eq(recurrences.id, bill.id)).run();
    return { bill: readBill(tx, bill.id), transaction, created: !existing };
  });
}
