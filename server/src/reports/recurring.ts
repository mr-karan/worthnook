import { monthContaining, monthWindow, monthKeySql } from "../month.ts";
import { salaryDay } from "../ledger/settings.ts";
import { and, asc, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, type Recurrence, type RecurrenceCadence, recurrences, transactions } from "../db/schema.ts";
import { CADENCE_MONTHS, type Cadence, stepDue } from "../bills/schedule.ts";
import { addDays, addMonths, todayInTimezone } from "../time.ts";
import { activityMetricPredicate } from "../transactions/activity_metrics.ts";

const UPCOMING_DAYS = 30;
const HISTORY_MONTHS = 12;
const PRICE_CHANGE_PERCENT = 5;
const STALE_INTERVALS = 2;

function scheduleOf(row: Recurrence): Cadence {
  return { cadence: row.cadence, anchorDay: row.anchorDay ?? Number(row.nextDueDate.slice(8)) };
}

/** Exact, unrounded minor units. */
function monthlyEquivalent(schedule: Cadence, amountCents: number): number {
  if (schedule.cadence === "weekly") return Math.abs(amountCents) * 52 / 12;
  return Math.abs(amountCents) / CADENCE_MONTHS[schedule.cadence];
}

/** A schedule with no payee matches nothing. */
function matcher(rows: Recurrence[]): SQL | undefined {
  const payeeNames = rows.flatMap((row) => row.payeeName === null ? [] : [row.payeeName]);
  return payeeNames.length ? inArray(transactions.payeeName, payeeNames) : undefined;
}

export interface UpcomingOccurrence {
  recurrenceId: string;
  date: string;
  payeeName: string | null;
  amountCents: number;
  accountId: string;
  accountName: string;
  categoryId: string | null;
  notes: string | null;
  cadence: RecurrenceCadence;
}

export interface RecurringMonth {
  month: string;
  actualCents: number;
  committedCents: number;
}

export type RecurringFlag =
  | { kind: "price_change"; recurrenceId: string; payeeName: string | null; expectedCents: number;
    latestCents: number; latestDate: string }
  | { kind: "stale"; recurrenceId: string; payeeName: string | null; expectedSince: string;
    lastSeenDate: string | null };

export interface RecurringReport {
  asOf: string;
  upcoming: UpcomingOccurrence[];
  monthly: RecurringMonth[];
  flags: RecurringFlag[];
}

function upcomingOccurrences(db: Db, rows: Recurrence[], asOf: string): UpcomingOccurrence[] {
  const names = new Map(db.select({ id: accounts.id, name: accounts.name }).from(accounts).all()
    .map((row) => [row.id, row.name]));
  const horizonEnd = addDays(asOf, UPCOMING_DAYS - 1);
  const result: UpcomingOccurrence[] = [];
  for (const row of rows) {
    const schedule = scheduleOf(row);
    // Bounds a weekly cadence saved decades ago.
    let date = row.nextDueDate;
    for (let step = 0; step < 20_000 && date <= horizonEnd; step++) {
      if (date >= asOf) {
        result.push({
          recurrenceId: row.id, date, payeeName: row.payeeName, amountCents: row.amountCents,
          accountId: row.accountId, accountName: names.get(row.accountId) ?? "Unknown account",
          categoryId: row.categoryId, notes: row.notes, cadence: schedule.cadence,
        });
      }
      date = stepDue(schedule, row.nextDueDate, step + 1);
    }
  }
  // The id keeps same-day order stable.
  return result.sort((a, b) => a.date.localeCompare(b.date)
    || (a.payeeName ?? "").localeCompare(b.payeeName ?? "") || a.recurrenceId.localeCompare(b.recurrenceId));
}

function monthlyHistory(db: Db, outflows: Recurrence[], asOf: string): RecurringMonth[] {
  const startDay = salaryDay(db);
  const lastMonth = monthContaining(asOf, startDay);
  const firstMonth = addMonths(lastMonth, -(HISTORY_MONTHS - 1));
  const committedCents = Math.round(outflows.reduce(
    (total, row) => total + monthlyEquivalent(scheduleOf(row), row.amountCents), 0));
  const match = matcher(outflows);
  const actual = new Map(match === undefined ? [] : db.select({
    month: monthKeySql(transactions.date, startDay),
    cents: sql<number>`-coalesce(sum(${transactions.amountCents}), 0)`,
  }).from(transactions).where(and(
    gte(transactions.date, monthWindow(firstMonth, startDay).startDate), lte(transactions.date, asOf),
    activityMetricPredicate("spending"), match,
  )).groupBy(monthKeySql(transactions.date, startDay)).all().map((row) => [row.month, row.cents]));
  return Array.from({ length: HISTORY_MONTHS }, (_, index) => {
    const month = addMonths(firstMonth, index);
    return { month, actualCents: actual.get(month) ?? 0, committedCents };
  });
}

function latestCharge(db: Db, row: Recurrence, asOf: string) {
  const match = matcher([row]);
  if (match === undefined) throw new Error(`Recurrence ${row.id} has no payee to match`);
  // A refund from the same payee is not the price; only charges are.
  return db.select({ date: transactions.date, amountCents: transactions.amountCents }).from(transactions)
    .where(and(lte(transactions.date, asOf), activityMetricPredicate("gross"), match))
    .orderBy(desc(transactions.date), desc(transactions.createdAt)).limit(1).get();
}

function scheduleFlags(db: Db, outflows: Recurrence[], asOf: string, timezone: string): RecurringFlag[] {
  const flags: RecurringFlag[] = [];
  for (const row of outflows) {
    const latest = latestCharge(db, row, asOf);
    const expectedCents = -row.amountCents;
    if (latest && Math.abs(latest.amountCents - row.amountCents) * 100 > PRICE_CHANGE_PERCENT * expectedCents) {
      flags.push({
        kind: "price_change", recurrenceId: row.id, payeeName: row.payeeName, expectedCents,
        latestCents: -latest.amountCents, latestDate: latest.date,
      });
    }
    // Measured back from asOf itself, not snapped to the schedule's anchor day.
    const expectedSince = stepDue({ ...scheduleOf(row), anchorDay: null }, asOf, -STALE_INTERVALS);
    // A schedule saved inside the window has not had the chance to miss a charge.
    const savedBeforeWindow = todayInTimezone(timezone, new Date(row.createdAt)) <= expectedSince;
    if (savedBeforeWindow && (!latest || latest.date < expectedSince)) {
      flags.push({
        kind: "stale", recurrenceId: row.id, payeeName: row.payeeName, expectedSince,
        lastSeenDate: latest?.date ?? null,
      });
    }
  }
  return flags;
}

/** Advisory only. Only outgoing named schedules feed history and flags, so the committed line matches what the bars can match. */
export function recurringReport(db: Db, asOf: string, timezone: string): RecurringReport {
  const rows = db.select().from(recurrences).where(eq(recurrences.active, true)).orderBy(asc(recurrences.id)).all();
  const outflows = rows.filter((row) => row.amountCents < 0 && row.payeeName !== null);
  return {
    asOf,
    upcoming: upcomingOccurrences(db, rows, asOf),
    monthly: monthlyHistory(db, outflows, asOf),
    flags: scheduleFlags(db, outflows, asOf, timezone),
  };
}
