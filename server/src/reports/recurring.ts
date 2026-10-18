import { monthContaining, monthWindow, monthKeySql } from "../month.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { and, asc, desc, gte, inArray, lte, sql, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, recurrences, transactions } from "../db/schema.ts";
import { addDays, addMonths, lastDayOfMonth, todayInTimezone } from "../time.ts";
import { activityMetricPredicate } from "../transactions/activity_metrics.ts";

type Recurrence = typeof recurrences.$inferSelect;

export const CADENCES = ["daily", "weekly", "monthly", "yearly"] as const;
type Cadence = typeof CADENCES[number];

const UPCOMING_DAYS = 30;
const HISTORY_MONTHS = 12;
const PRICE_CHANGE_PERCENT = 5;
const STALE_INTERVALS = 2;

interface Schedule {
  cadence: Cadence;
  interval: number;
  anchorDay: number | null;
}

function cadenceOf(row: Recurrence): Cadence {
  const cadence = CADENCES.find((value) => value === row.cadence);
  if (!cadence) throw new Error(`Recurrence ${row.id} has unsupported cadence ${row.cadence}`);
  return cadence;
}

function scheduleOf(row: Recurrence): Schedule {
  return { cadence: cadenceOf(row), interval: row.interval, anchorDay: row.anchorDay ?? Number(row.nextDate.slice(8)) };
}

/** Clamped to the target month's length, so a schedule on the 31st posts on 28 Feb and recovers in March. */
function shiftMonths(date: string, months: number, anchorDay: number): string {
  const month = addMonths(date.slice(0, 7), months);
  const last = Number(lastDayOfMonth(month).slice(8));
  return `${month}-${String(Math.min(anchorDay, last)).padStart(2, "0")}`;
}

/** Negative `steps` go back. */
function stepSchedule(schedule: Schedule, date: string, steps: number): string {
  const count = schedule.interval * steps;
  if (schedule.cadence === "daily") return addDays(date, count);
  if (schedule.cadence === "weekly") return addDays(date, 7 * count);
  const months = schedule.cadence === "yearly" ? 12 * count : count;
  return shiftMonths(date, months, schedule.anchorDay ?? Number(date.slice(8)));
}

/** Exact, unrounded minor units. */
function monthlyEquivalent(schedule: Schedule, amountCents: number): number {
  const perInterval = Math.abs(amountCents) / schedule.interval;
  if (schedule.cadence === "daily") return perInterval * 365 / 12;
  if (schedule.cadence === "weekly") return perInterval * 52 / 12;
  if (schedule.cadence === "yearly") return perInterval / 12;
  return perInterval;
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
  cadence: Cadence;
  interval: number;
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
    // Bounds a daily cadence saved decades ago.
    let date = row.nextDate;
    for (let step = 0; step < 20_000 && date <= horizonEnd; step++) {
      if (date >= asOf) {
        result.push({
          recurrenceId: row.id, date, payeeName: row.payeeName, amountCents: row.amountCents,
          accountId: row.accountId, accountName: names.get(row.accountId) ?? "Unknown account",
          categoryId: row.categoryId, notes: row.notes, cadence: schedule.cadence, interval: schedule.interval,
        });
      }
      date = stepSchedule(schedule, row.nextDate, step + 1);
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
    cents: sql<number>`-coalesce(sum(${transactions.planAmountCents}), 0)`,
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
  return db.select({ date: transactions.date, amountCents: transactions.planAmountCents }).from(transactions)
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
    const expectedSince = stepSchedule({ ...scheduleOf(row), anchorDay: null }, asOf, -STALE_INTERVALS);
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
  const rows = db.select().from(recurrences).orderBy(asc(recurrences.id)).all();
  const outflows = rows.filter((row) => row.amountCents < 0 && row.payeeName !== null);
  return {
    asOf,
    upcoming: upcomingOccurrences(db, rows, asOf),
    monthly: monthlyHistory(db, outflows, asOf),
    flags: scheduleFlags(db, outflows, asOf, timezone),
  };
}
