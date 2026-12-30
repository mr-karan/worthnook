import { desc, eq, sql } from "drizzle-orm";

import { changes, type Recurrence, recurrences, type Transaction } from "../db/schema.ts";
import type { RowChange } from "../ledger/journal.ts";
import { householdToday } from "../ledger/settings.ts";
import type { DbOrTx } from "../repos/command.ts";
import { activeOutflows, advance, billPayments, dueAt } from "./schedule.ts";

/** A bill that falls due again because the payment that moved it on is gone. */
export interface DueAgain {
  billId: string;
  name: string;
  dueDate: string;
}

type Saved = NonNullable<RowChange["after"]>;
/** Only what sets the dates: a renamed bill, or one with a new amount, is still the bill this payment moved on. */
const SCHEDULE = ["nextDueDate", "cadence", "anchorDay", "endDate", "active"] as const;
const same = (bill: Recurrence, saved: Saved) => SCHEDULE
  .every(field => (field === "active" ? Number(bill.active) : bill[field]) === (saved[field] ?? null));

/** The bill as `saved`, whose flags are 0 or 1 and which may predate a column. */
const billFrom = (bill: Recurrence, saved: Saved): Recurrence =>
  ({ ...bill, nextDueDate: String(saved.nextDueDate), active: !!saved.active, updatedAt: Number(saved.updatedAt) });

/** The payments one saved change took for this bill, in the order it applied them: charges already logged by date, then the one marked paid. */
function paymentsIn(rows: RowChange[], billId: string): string[] {
  const paid = rows.filter(({ table, before, after }) => table === "transactions" && after?.recurrenceId === billId && before?.recurrenceId !== billId);
  // Marking paid saves its own row before the earlier charges it confirms.
  const linked = paid.filter(row => row.before);
  const booked = paid.filter(row => !row.before);
  const main = booked.length ? booked : linked.splice(0, 1);
  linked.sort((a, b) => String(a.after!.date).localeCompare(String(b.after!.date))
    || Number(a.after!.createdAt) - Number(b.after!.createdAt) || String(a.after!.id).localeCompare(String(b.after!.id)));
  return [...linked, ...main].map(row => String(row.after!.id));
}

/** Where the bill goes back to without these payments. The saved changes say what each one moved, so nothing is guessed. */
function rewind(db: DbOrTx, bill: Recurrence, removed: ReadonlySet<string>): Recurrence {
  const saved = db.select({ rows: changes.rows }).from(changes).where(sql`${changes.undoes} IS NULL
    AND EXISTS (SELECT 1 FROM json_each(${changes.rows}) WHERE value->>'$.table' = 'recurrences' AND value->>'$.after.id' = ${bill.id})
    AND EXISTS (SELECT 1 FROM json_each(${changes.rows}) WHERE value->>'$.table' = 'transactions' AND value->>'$.after.recurrenceId' = ${bill.id})`)
    .orderBy(desc(changes.id)).all();
  let current = bill;
  for (const { rows } of saved) {
    const { before, after } = rows.find(row => row.table === "recurrences" && row.after?.id === bill.id)!;
    if (!before || !after) continue;
    const payments = paymentsIn(rows, bill.id);
    const start = billFrom(bill, before);
    // The bill as this change left it once its first `count` payments stand. An edit, a skip or a newer payment matches none.
    const state = (count: number): Recurrence => ({ ...start, ...advance(start, count), updatedAt: Number(after.updatedAt) });
    if (!same({ ...bill, ...state(payments.length) }, after)) continue;
    let count = payments.length;
    while (count > 0 && !same(current, { ...after, nextDueDate: state(count).nextDueDate, active: Number(state(count).active) })) count--;
    if (count === 0) continue;
    const held = count;
    while (count > 0 && removed.has(payments[count - 1]!)) count--;
    if (count === held) return current;
    // Back to the saved row, `updatedAt` too, so deleting the payment before this one finds the bill unedited.
    current = count === 0 ? start : state(count);
    if (count > 0) return current;
  }
  return current;
}

function rewound(db: DbOrTx, removed: readonly Transaction[]): Recurrence[] {
  const ids = new Set(removed.map(row => row.id));
  return [...new Set(removed.flatMap(row => row.recurrenceId ?? []))].flatMap(billId => {
    const bill = db.select().from(recurrences).where(eq(recurrences.id, billId)).get();
    if (!bill) return [];
    const next = rewind(db, bill, ids);
    return next === bill ? [] : [next];
  });
}

function dueAgain(db: DbOrTx, bills: Recurrence[]): DueAgain[] {
  if (!bills.length) return [];
  const ids = new Set(bills.map(bill => bill.id));
  const { matches } = billPayments(db, [...activeOutflows(db).filter(bill => !ids.has(bill.id)), ...bills.filter(bill => bill.amountCents < 0)], householdToday(db));
  return bills.flatMap(bill => {
    // A charge logged without marking it paid may already cover this date.
    const dueDate = dueAt(bill, matches.get(bill.id)?.length ?? 0);
    return dueDate === null ? [] : [{ billId: bill.id, name: bill.name, dueDate }];
  });
}

/** The bills that deleting these transactions would make due again. Changes nothing. */
export function previewDueAgain(db: DbOrTx, removed: readonly Transaction[]): DueAgain[] {
  return dueAgain(db, rewound(db, removed));
}

/**
 * Makes bills due again after their latest payments were deleted, and says which. Call it inside the command that deletes, once
 * for all of its transactions: two payments of one bill go back two dates. A bill edited, skipped or paid since stays as it is.
 */
export function rollBackBills(tx: DbOrTx, removed: readonly Transaction[]): DueAgain[] {
  const bills = rewound(tx, removed);
  for (const { id, nextDueDate, active, updatedAt } of bills) {
    tx.update(recurrences).set({ nextDueDate, active, updatedAt }).where(eq(recurrences.id, id)).run();
  }
  return dueAgain(tx, bills);
}
