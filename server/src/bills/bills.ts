import { asc, desc, eq, inArray, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, categories, changes, type Recurrence, recurrences, type Transaction, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { type DbOrTx, ledgerOperation, newId, recordChange, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { createTransaction, TransactionNotFoundError } from "../transactions/mutations.ts";
import { householdToday, readSettings } from "../ledger/settings.ts";
import { activeOutflows, advance, anchorFor, billPayments, dueAt, nextOpen } from "./schedule.ts";

export interface BillView extends Recurrence {
  accountName: string;
  categoryName: string | null;
}

export type BillInput = Omit<Recurrence, "id" | "anchorDay" | "endDate" | "createdAt" | "updatedAt"> & { anchorDay?: number | null; endDate?: string | null };
export type BillPatch = Partial<BillInput>;

export class BillNotFoundError extends DomainError {
  constructor(id: string) {
    super("This bill was deleted.", 404, "bill_not_found", { id });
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
  const id = recordCommand(db, tx => insertBill(tx, input));
  return readBill(db, id);
}

/** A one-off ends by itself, so it keeps no end date. */
function endOf(bill: Pick<Recurrence, "cadence" | "nextDueDate" | "active"> & { endDate?: string | null }): string | null {
  const endDate = bill.cadence === "once" ? null : bill.endDate ?? null;
  if (bill.active && endDate !== null && endDate < bill.nextDueDate) {
    throw new DomainError("The end date is before the next payment. Choose a later end date, or an earlier payment date.", 400, "invalid_end_date");
  }
  return endDate;
}

export function insertBill(tx: DbOrTx, input: BillInput) {
  const at = nowMs();
  const id = newId();
  tx.insert(recurrences).values({
    ...input, id, endDate: endOf(input), anchorDay: anchorFor(input.cadence, input.nextDueDate, input.anchorDay),
    createdAt: at, updatedAt: at,
  }).run();
  return id;
}

/** A new due date re-derives the anchor unless the patch names one. */
export function updateBill(db: Db, id: string, patch: BillPatch): BillView {
  recordCommand(db, (tx) => {
    const existing = tx.select().from(recurrences).where(eq(recurrences.id, id)).get();
    if (!existing) throw new BillNotFoundError(id);
    const cadence = patch.cadence ?? existing.cadence;
    const nextDueDate = patch.nextDueDate ?? existing.nextDueDate;
    const anchorDay = "anchorDay" in patch ? patch.anchorDay : nextDueDate === existing.nextDueDate ? existing.anchorDay : null;
    tx.update(recurrences).set({
      ...patch,
      endDate: endOf({ ...existing, ...patch }),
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
  | { kind: "link"; transactionId: string; dueDate?: string }
  | { kind: "book"; id?: string; dueDate?: string; date: string; amountCents?: number; accountId?: string; notes?: string | null };

export interface MarkPaidResult {
  bill: BillView;
  transaction: Transaction;
  /** False when a retry found the payment already recorded. */
  created: boolean;
  /** Undoes the payment and puts the due date back. Null when a retry found it already booked. */
  changeId: number | null;
}

/** Says who paid the occurrence due on `dueDate`, or null when no recorded payment moved the bill past it. */
function alreadyPaid(tx: DbOrTx, bill: BillView, dueDate: string, nextDue: string | null): string | null {
  const paid = tx.select({ actor: changes.actor }).from(changes).where(sql`
    EXISTS (SELECT 1 FROM json_each(${changes.rows}) WHERE value->>'$.table' = 'recurrences' AND value->>'$.after.id' = ${bill.id}
      AND value->>'$.before.nextDueDate' <= ${dueDate}
      AND (value->>'$.after.nextDueDate' > ${dueDate} OR value->>'$.before.active' = 1 AND value->>'$.after.active' = 0))
    AND EXISTS (SELECT 1 FROM json_each(${changes.rows}) WHERE value->>'$.table' = 'transactions'
      AND value->>'$.after.recurrenceId' = ${bill.id})`).orderBy(desc(changes.id)).limit(1).get();
  if (!paid) return null;
  const next = nextDue && new Date(nextDue + "T00:00:00Z").toLocaleDateString(readSettings(tx).currencyCode === "USD" ? "en-US" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const who = paid.actor === ledgerOperation.getStore()?.actor() ? null : paid.actor;
  return `${who ? `${who} already marked ${bill.name} paid` : `${bill.name} was already marked paid`}.${next ? ` Next due ${next}.` : ""}`;
}

/** Keeps earlier manual payments visible after the stored schedule moves past them. */
function moveOn(tx: DbOrTx, bill: Recurrence, steps: number, prior: string[]) {
  if (prior.length) {
    tx.update(transactions).set({ recurrenceId: bill.id, updatedAt: nowMs() }).where(inArray(transactions.id, prior)).run();
  }
  tx.update(recurrences).set({ ...advance(bill, steps), updatedAt: nowMs() }).where(eq(recurrences.id, bill.id)).run();
}

/** Passes over the oldest open date without a payment. Sending the date shown makes a retry harmless. */
export function skipBill(db: Db, billId: string, dueDate: string): { bill: BillView; changeId: number | null } {
  const { value, changeId } = recordChange(db, (tx) => {
    const bill = readBill(tx, billId);
    const today = householdToday(tx);
    const prior = billPayments(tx, activeOutflows(tx), today).matches.get(billId) ?? [];
    const steps = nextOpen(bill, prior.length, today);
    if (!bill.active || dueAt(bill, steps) !== dueDate) {
      throw new DomainError("This bill changed. Check the next payment before trying again.", 409, "bill_changed");
    }
    moveOn(tx, bill, steps + 1, prior);
    return readBill(tx, billId);
  });
  return { bill: value, changeId };
}

/**
 * Records one payment of the bill's oldest unpaid occurrence and advances `nextDueDate` one step,
 * atomically. Linking a row already linked to this bill, or retrying with a booked `id`, changes nothing.
 */
export function markBillPaid(db: Db, billId: string, input: MarkPaid): MarkPaidResult {
  const { value, changeId } = recordChange(db, (tx) => {
    const bill = readBill(tx, billId);
    const existingId = input.kind === "link" ? input.transactionId : input.id;
    const existing = existingId === undefined
      ? undefined
      : tx.select().from(transactions).where(eq(transactions.id, existingId)).get();

    if (existing?.recurrenceId === bill.id) return { bill, transaction: existing, created: false };
    const { matches, options } = billPayments(tx, activeOutflows(tx), householdToday(tx));
    const matched = matches.get(billId) ?? [];
    // Linking a payment already counted by the schedule confirms that week, not the following one.
    const index = input.kind === "link" ? matched.indexOf(input.transactionId) : -1;
    const prior = index < 0 ? matched : matched.slice(0, index);
    const due = bill.active ? dueAt(bill, prior.length) : null;
    const staleChoice = input.kind === "link" && input.dueDate !== undefined &&
      !options.get(billId)?.some(row => row.id === input.transactionId);
    if (input.dueDate !== undefined && (due === null || input.dueDate < due)) {
      const paid = alreadyPaid(tx, bill, input.dueDate, due);
      if (paid) throw new DomainError(paid, 409, "bill_changed");
    }
    if (due === null || staleChoice || (input.dueDate !== undefined && input.dueDate !== due)) {
      throw new DomainError("This bill changed. Check the next payment before trying again.", 409, "bill_changed");
    }

    let transaction: Transaction;
    if (input.kind === "link") {
      if (!existing) throw new TransactionNotFoundError(input.transactionId);
      if (existing.recurrenceId) {
        throw new DomainError("This transaction already pays another bill.", 409, "transaction_linked_elsewhere");
      }
      if (existing.transferGroupId || Math.sign(existing.amountCents) !== Math.sign(bill.amountCents)) {
        throw new DomainError("Choose a payment in the same direction as the bill, excluding transfers.", 400, "invalid_payment");
      }
      transaction = { ...existing, recurrenceId: bill.id, updatedAt: nowMs() };
      tx.update(transactions).set({ recurrenceId: bill.id, updatedAt: transaction.updatedAt })
        .where(eq(transactions.id, existing.id)).run();
    } else {
      if (existing) throw new DomainError("This transaction already exists.", 409, "transaction_id_conflict");
      if (input.amountCents !== undefined && Math.sign(input.amountCents) !== Math.sign(bill.amountCents)) {
        throw new DomainError("amountCents must have the bill's sign: negative for a bill you pay", 400, "invalid_amount");
      }
      const at = nowMs();
      transaction = createTransaction(tx, {
        id: input.id ?? newId(),
        accountId: input.accountId ?? bill.accountId,
        categoryId: bill.categoryId,
        payeeName: bill.payeeName ?? bill.name,
        amountCents: input.amountCents ?? bill.amountCents,
        date: input.date,
        notes: input.notes === undefined ? bill.notes : input.notes,
        cleared: true,
        origin: "recurrence",
        recurrenceId: bill.id,
        createdAt: at,
        updatedAt: at,
      });
    }
    moveOn(tx, bill, prior.length + 1, prior);
    return { bill: readBill(tx, bill.id), transaction, created: !existing };
  });
  return { ...value, changeId };
}
