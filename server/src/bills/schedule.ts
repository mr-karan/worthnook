import { and, eq, gt, inArray, isNotNull, isNull, lt, lte } from "drizzle-orm";

import type { DbOrTx } from "../repos/command.ts";
import { type Recurrence, type RecurrenceCadence, recurrences, transactions } from "../db/schema.ts";
import { addDays, addMonths, dayDiff, lastDayOfMonth, monthsBetween } from "../time.ts";
import { normalizePayeeKey } from "../transactions/payee_memory.ts";

export interface Cadence {
  cadence: RecurrenceCadence;
  anchorDay: number | null;
}

// A one-off has no cycle. It borrows a month as the distance its payment can be from the due date; `dueAt` stops it repeating.
const CYCLE: Record<RecurrenceCadence, { days: number } | { months: number }> = {
  once: { months: 1 }, weekly: { days: 7 }, biweekly: { days: 14 },
  monthly: { months: 1 }, quarterly: { months: 3 }, semiannual: { months: 6 }, yearly: { months: 12 },
};

/** How many payments a year. A one-off isn't a regular cost, so it has none. */
export function paymentsPerYear(cadence: RecurrenceCadence): number {
  if (cadence === "once") return 0;
  const cycle = CYCLE[cadence];
  return "days" in cycle ? 364 / cycle.days : 12 / cycle.months;
}

// Bounds a weekly schedule left unpaid for years.
const MAX_STEPS = 2_000;

/** Cadences counted in months keep the first due date's day unless told otherwise; the others have none. */
export function anchorFor(cadence: RecurrenceCadence, nextDueDate: string, anchorDay: number | null | undefined): number | null {
  if (cadence === "once" || "days" in CYCLE[cadence]) return null;
  return anchorDay ?? Number(nextDueDate.slice(8));
}

/** Clamped to the target month's length, so the 31st steps to 28 Feb and back to 31 Mar. Negative `steps` go back.
 * It knows nothing of when a bill ends: use `dueAt` for a payment that will fall due. */
export function stepDue(schedule: Cadence, date: string, steps = 1): string {
  const cycle = CYCLE[schedule.cadence];
  if ("days" in cycle) return addDays(date, cycle.days * steps);
  const month = addMonths(date.slice(0, 7), cycle.months * steps);
  const anchor = schedule.anchorDay ?? Number(date.slice(8));
  const last = Number(lastDayOfMonth(month).slice(8));
  return `${month}-${String(Math.min(anchor, last)).padStart(2, "0")}`;
}

type Schedule = Pick<Recurrence, "cadence" | "anchorDay" | "nextDueDate" | "endDate">;

/** The date of the payment `steps` after the next one, or null once the bill has ended. */
export function dueAt(bill: Schedule, steps: number): string | null {
  if (bill.cadence === "once" && steps > 0) return null;
  // The next date is stored, so it stands even if a changed anchor day would step elsewhere.
  const date = steps === 0 ? bill.nextDueDate : stepDue(bill, bill.nextDueDate, steps);
  return bill.endDate !== null && date > bill.endDate ? null : date;
}

/** The saved fields once `steps` more payments are made or skipped. A one-off, or a bill past its end date, stops being active. */
export function advance(bill: Schedule, steps: number): Pick<Recurrence, "nextDueDate" | "active"> {
  return {
    nextDueDate: bill.cadence === "once" ? bill.nextDueDate : stepDue(bill, bill.nextDueDate, steps),
    active: dueAt(bill, steps) !== null,
  };
}

/** Whether every payment has been made or skipped, as opposed to paused. */
export function hasEnded(bill: Recurrence, paid: number, today: string): boolean {
  if (!bill.active) return bill.cadence === "once" || dueAt(bill, 0) === null;
  return dueAt(bill, nextOpen(bill, paid, today)) === null;
}

/** Steps to this cycle's payday, or the one just before it. Unlike bills, missed paydays are never a source of funds. */
export function currentCycle(source: Schedule, today: string): number {
  if (source.cadence === "once" || source.nextDueDate >= today) return 0;
  const cycle = CYCLE[source.cadence];
  return "days" in cycle
    ? Math.ceil(dayDiff(today, source.nextDueDate) / cycle.days)
    : Math.floor(monthsBetween(source.nextDueDate.slice(0, 7), today.slice(0, 7)) / cycle.months);
}

/** Steps to the next payment nobody has made: past `paid` matched charges for a bill, past missed paydays for income. */
export function nextOpen(bill: Recurrence, paid: number, today: string): number {
  if (bill.amountCents < 0) return paid;
  const steps = currentCycle(bill, today);
  const date = dueAt(bill, steps);
  return date !== null && date < today ? steps + 1 : steps;
}

export interface Occurrence {
  bill: Recurrence;
  dueDate: string;
  canMarkPaid: boolean;
  paymentOptions?: PaymentOption[];
}

export type PaymentOption = Pick<typeof transactions.$inferSelect, "id" | "date" | "amountCents">;

/** The first due date on or after a payment, even if years of payments were missed. */
function cycleEnd(bill: Recurrence, date: string): string {
  const start = bill.nextDueDate;
  if (date <= start) return start;
  const cycle = CYCLE[bill.cadence];
  if ("days" in cycle) return stepDue(bill, start, Math.ceil(dayDiff(date, start) / cycle.days));
  const months = monthsBetween(start.slice(0, 7), date.slice(0, 7));
  const steps = Math.max(1, Math.ceil(months / cycle.months));
  const end = stepDue(bill, start, steps);
  return end < date ? stepDue(bill, start, steps + 1) : end;
}

/** A payment can settle one bill only. Leave ties on either side for the owner to resolve. */
export function billPayments(db: DbOrTx, bills: Recurrence[], today: string) {
  const matches = new Map<string, string[]>();
  const options = new Map<string, PaymentOption[]>();
  if (!bills.length) return { matches, options };
  const merchant = (account: string, payee: string | null) => JSON.stringify([account, normalizePayeeKey(payee)]);
  const byMerchant = Map.groupBy(bills, b => merchant(b.accountId, b.payeeName ?? b.name));
  const earliest = bills.map(b => stepDue(b, b.nextDueDate, -1)).sort()[0]!;
  const rows = db.select({
    id: transactions.id, accountId: transactions.accountId, payeeName: transactions.payeeName,
    amountCents: transactions.amountCents, date: transactions.date,
  }).from(transactions).where(and(
    isNull(transactions.recurrenceId), isNull(transactions.transferGroupId), isNotNull(transactions.payeeName),
    lt(transactions.amountCents, 0), gt(transactions.date, earliest), lte(transactions.date, today),
    inArray(transactions.accountId, [...new Set(bills.map((bill) => bill.accountId))]),
  )).orderBy(transactions.date, transactions.createdAt, transactions.id).all();
  const purchases = Map.groupBy(rows, row => merchant(row.accountId, row.payeeName));
  for (const [key, group] of byMerchant) {
    const charges = purchases.get(key);
    if (!charges) continue;
    const claimed = new Set<string>();
    for (const bill of group) {
      if (group.some(other => other !== bill && other.amountCents === bill.amountCents)) continue;
      const since = stepDue(bill, bill.nextDueDate, -1);
      const exact = charges.filter(row => row.date > since && row.amountCents === bill.amountCents);
      const ids: string[] = [];
      for (const [i, row] of exact.entries()) {
        // One unambiguous charge per payment cycle, applied oldest first even when late.
        const next = exact[i + 1];
        if (next && next.date <= cycleEnd(bill, row.date)) break;
        // The bill's last payment is already made, so this charge is something else.
        if (dueAt(bill, ids.length) === null) break;
        claimed.add(row.id);
        ids.push(row.id);
      }
      if (ids.length) matches.set(bill.id, ids);
    }
    for (const bill of group) {
      const since = stepDue(bill, bill.nextDueDate, (matches.get(bill.id)?.length ?? 0) - 1);
      const choices = charges.filter(row => row.date > since && !claimed.has(row.id));
      if (choices.length) options.set(bill.id, choices.map(({ id, date, amountCents }) => ({ id, date, amountCents })));
    }
  }
  return { matches, options };
}

export function activeOutflows(db: DbOrTx) {
  return db.select().from(recurrences).where(and(eq(recurrences.active, true), lt(recurrences.amountCents, 0))).all();
}

/** Without the bills whose last payment is already logged but not marked paid. */
export function unfinishedOutflows(db: DbOrTx, today: string) {
  const bills = activeOutflows(db);
  const { matches } = billPayments(db, bills, today);
  return bills.filter(bill => dueAt(bill, matches.get(bill.id)?.length ?? 0) !== null);
}

/** Step from the original anchor, so a short February cannot move March's payment. */
export function billLedger(db: DbOrTx, through: string, today: string, bills = activeOutflows(db)) {
  const { matches, options } = billPayments(db, bills, today);
  const open: Occurrence[] = [];
  for (const bill of bills) {
    const paid = matches.get(bill.id)?.length ?? 0;
    for (let i = paid; i < MAX_STEPS; i++) {
      const dueDate = dueAt(bill, i);
      if (dueDate === null || dueDate > through) break;
      open.push({ bill, dueDate, canMarkPaid: i === paid, paymentOptions: i === paid ? options.get(bill.id) : undefined });
    }
  }
  open.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.bill.name.localeCompare(b.bill.name) || a.bill.id.localeCompare(b.bill.id));
  return { open, matches };
}
