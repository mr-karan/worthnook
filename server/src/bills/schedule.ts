import { and, eq, gt, inArray, isNotNull, isNull, lt } from "drizzle-orm";

import type { DbOrTx } from "../repos/command.ts";
import { type Recurrence, type RecurrenceCadence, recurrences, transactions } from "../db/schema.ts";
import { addDays, addMonths, lastDayOfMonth } from "../time.ts";
import { normalizePayeeKey } from "../transactions/payee_memory.ts";

export interface Cadence {
  cadence: RecurrenceCadence;
  anchorDay: number | null;
}

export const CADENCE_MONTHS: Record<Exclude<RecurrenceCadence, "weekly">, number> = { monthly: 1, quarterly: 3, yearly: 12 };

// Bounds a weekly schedule left unpaid for years.
const MAX_STEPS = 2_000;

/** Monthly, quarterly and yearly bills keep the first due date's day unless told otherwise; weekly has none. */
export function anchorFor(cadence: RecurrenceCadence, nextDueDate: string, anchorDay: number | null | undefined): number | null {
  if (cadence === "weekly") return null;
  return anchorDay ?? Number(nextDueDate.slice(8));
}

/** Clamped to the target month's length, so the 31st steps to 28 Feb and back to 31 Mar. Negative `steps` go back. */
export function stepDue(schedule: Cadence, date: string, steps = 1): string {
  if (schedule.cadence === "weekly") return addDays(date, 7 * steps);
  const month = addMonths(date.slice(0, 7), CADENCE_MONTHS[schedule.cadence] * steps);
  const anchor = schedule.anchorDay ?? Number(date.slice(8));
  const last = Number(lastDayOfMonth(month).slice(8));
  return `${month}-${String(Math.min(anchor, last)).padStart(2, "0")}`;
}

export interface Occurrence {
  bill: Recurrence;
  dueDate: string;
}

export interface PayeePayment extends Occurrence {
  transaction: { id: string; date: string; amountCents: number };
}

export interface BillLedger {
  /** Unpaid occurrences from each bill's nextDueDate through `through`, oldest first. */
  open: Occurrence[];
  /** Unlinked rows that read as a bill's payment, each settling that bill's oldest unpaid occurrence. */
  payeePaid: PayeePayment[];
}

/** The payee a bill's payment carries. */
export function billPayeeKey(bill: Pick<Recurrence, "payeeName" | "name">): string | null {
  return normalizePayeeKey(bill.payeeName ?? bill.name);
}

/**
 * Every active outgoing bill's unpaid occurrences through `through`.
 *
 * Mark-paid advances `nextDueDate`, so a linked payment is already behind it. A row booked by hand is
 * not: an unlinked outflow on the bill's account with the bill's payee settles the oldest unpaid
 * occurrence when it is dated after the occurrence before that one. Each row settles one bill.
 */
export function billLedger(db: DbOrTx, through: string): BillLedger {
  const bills = db.select().from(recurrences)
    .where(and(eq(recurrences.active, true), lt(recurrences.amountCents, 0)))
    .orderBy(recurrences.nextDueDate, recurrences.name, recurrences.id).all();
  const candidates = payeeCandidates(db, bills);
  const claimed = new Set<string>();
  const open: Occurrence[] = [];
  const payeePaid: PayeePayment[] = [];
  for (const bill of bills) {
    const key = billPayeeKey(bill);
    let previousDue = stepDue(bill, bill.nextDueDate, -1);
    let dueDate = bill.nextDueDate;
    let steps = 0;
    for (const row of candidates) {
      // A second row in one cycle is another purchase, not next cycle's payment.
      if (row.accountId !== bill.accountId || row.key !== key || row.date <= previousDue || claimed.has(row.id)) continue;
      claimed.add(row.id);
      payeePaid.push({ bill, dueDate, transaction: { id: row.id, date: row.date, amountCents: row.amountCents } });
      previousDue = dueDate;
      dueDate = stepDue(bill, dueDate);
      steps++;
    }
    for (; dueDate <= through && steps < MAX_STEPS; steps++) {
      open.push({ bill, dueDate });
      dueDate = stepDue(bill, dueDate);
    }
  }
  open.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.bill.name.localeCompare(b.bill.name) || a.bill.id.localeCompare(b.bill.id));
  return { open, payeePaid };
}

/** Unlinked, non-transfer outflows on the bills' accounts whose payee may be one of theirs, oldest first. */
function payeeCandidates(db: DbOrTx, bills: Recurrence[]) {
  const keys = bills.flatMap((bill) => billPayeeKey(bill) ?? []);
  if (keys.length === 0) return [];
  const earliest = bills.reduce((min, bill) => {
    const since = stepDue(bill, bill.nextDueDate, -1);
    return since < min ? since : min;
  }, bills[0]!.nextDueDate);
  const wanted = new Set(keys);
  // Payee spelling is matched in code: SQL cannot collapse whitespace the way normalizePayeeKey does.
  return db.select({
    id: transactions.id,
    accountId: transactions.accountId,
    payeeName: transactions.payeeName,
    amountCents: transactions.amountCents,
    date: transactions.date,
  }).from(transactions).where(and(
    isNull(transactions.recurrenceId),
    isNull(transactions.transferGroupId),
    lt(transactions.amountCents, 0),
    gt(transactions.date, earliest),
    isNotNull(transactions.payeeName),
    inArray(transactions.accountId, [...new Set(bills.map((bill) => bill.accountId))]),
  )).orderBy(transactions.date, transactions.createdAt, transactions.id).all()
    .map((row) => ({ ...row, key: normalizePayeeKey(row.payeeName) }))
    .filter((row) => row.key !== null && wanted.has(row.key));
}
