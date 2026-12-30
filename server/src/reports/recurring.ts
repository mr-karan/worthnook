import { monthContaining, monthWindow, monthKeySql } from "../month.ts";
import { salaryDay } from "../ledger/settings.ts";
import type { RecurringMonth, RecurringFlag, SuggestedBill } from "../report_types.ts";
import { normalizePayeeKey } from "../transactions/payee_memory.ts";
import { isNotNull, isNull, and, asc, desc, eq, gte, inArray, lte, ne, or, sql, type SQL } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, type Recurrence, type RecurrenceCadence, recurrences, transactions } from "../db/schema.ts";
import { billLedger, paymentsPerYear, stepDue } from "../bills/schedule.ts";
import { addDays, addMonths, dayDiff, todayInTimezone } from "../time.ts";
import { activityBucket, outgoingPayment } from "../transactions/activity_metrics.ts";

const UPCOMING_DAYS = 30;
const HISTORY_MONTHS = 12;
const PRICE_CHANGE_PERCENT = 5;
const STALE_INTERVALS = 2;

/** Exact, unrounded minor units. */
function monthlyEquivalent({ cadence, amountCents }: Recurrence): number {
  return Math.abs(amountCents) * paymentsPerYear(cadence) / 12;
}

/** A bill with no payee is paid under its own name. */
function matcher(rows: Recurrence[]): SQL | undefined {
  return rows.length ? or(inArray(transactions.payeeName, rows.map(row => row.payeeName ?? row.name)),
    inArray(transactions.recurrenceId, rows.map(row => row.id))) : undefined;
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

export interface RecurringReport {
  asOf: string;
  upcoming: UpcomingOccurrence[];
  monthly: RecurringMonth[];
  flags: RecurringFlag[];
  suggestions: SuggestedBill[];
}

function upcomingOccurrences(db: Db, rows: Recurrence[], asOf: string): UpcomingOccurrence[] {
  const names = new Map(db.select({ id: accounts.id, name: accounts.name }).from(accounts).all()
    .map((row) => [row.id, row.name]));
  const horizonEnd = addDays(asOf, UPCOMING_DAYS - 1);
  const result = billLedger(db, horizonEnd, asOf, rows).open
    .filter(({ dueDate }) => dueDate >= asOf)
    .map(({ bill, dueDate }) => ({
      recurrenceId: bill.id, date: dueDate, payeeName: bill.payeeName, amountCents: bill.amountCents,
      accountId: bill.accountId, accountName: names.get(bill.accountId) ?? "Unknown account",
      categoryId: bill.categoryId, notes: bill.notes, cadence: bill.cadence,
    }));
  // The id keeps same-day order stable.
  return result.sort((a, b) => a.date.localeCompare(b.date)
    || (a.payeeName ?? "").localeCompare(b.payeeName ?? "") || a.recurrenceId.localeCompare(b.recurrenceId));
}

function monthlyHistory(db: Db, outflows: Recurrence[], asOf: string): RecurringMonth[] {
  const startDay = salaryDay(db);
  const lastMonth = monthContaining(asOf, startDay);
  const firstMonth = addMonths(lastMonth, -(HISTORY_MONTHS - 1));
  const committedCents = Math.round(outflows.reduce((total, row) => total + monthlyEquivalent(row), 0));
  const match = matcher(outflows);
  const actual = new Map(match === undefined ? [] : db.select({
    month: monthKeySql(transactions.date, startDay),
    cents: sql<number>`-coalesce(sum(${transactions.amountCents}), 0)`,
  }).from(transactions).where(and(
    gte(transactions.date, monthWindow(firstMonth, startDay).startDate), lte(transactions.date, asOf),
    sql`${activityBucket} in ('gross', 'refunds', 'investing')`, match,
  )).groupBy(monthKeySql(transactions.date, startDay)).all().map((row) => [row.month, row.cents]));
  return Array.from({ length: HISTORY_MONTHS }, (_, index) => {
    const month = addMonths(firstMonth, index);
    return { month, actualCents: actual.get(month) ?? 0, committedCents };
  });
}

// Two indexed seeks per schedule in one statement. Keep only the newest candidate
// from each source so a long history does not cross the SQLite boundary.
function latestCharges(db: Db, asOf: string, ambiguous: string[]) {
  const latest = (predicate: SQL) => sql`(
    SELECT id FROM transactions WHERE ${predicate}
      AND ${transactions.date} <= ${asOf} AND ${outgoingPayment}
    ORDER BY date DESC, created_at DESC, id DESC LIMIT 1)`;
  const linked = latest(sql`recurrence_id = r.id`);
  const unlinked = latest(sql`recurrence_id IS NULL AND account_id = r.account_id AND payee_name = r.payee_name
    AND (r.category_id IS NULL OR category_id = r.category_id)`);
  const rows = db.all<{ id: string; date: string; amountCents: number }>(sql`
    SELECT r.id, t.date, t.amount_cents AS amountCents
    FROM recurrences r JOIN transactions t ON t.id IN (
      ${linked}, CASE WHEN r.id NOT IN (SELECT value FROM json_each(${JSON.stringify(ambiguous)})) THEN ${unlinked} END)
    WHERE r.active = 1 AND r.amount_cents < 0 AND r.payee_name IS NOT NULL
    ORDER BY t.date, t.created_at, t.id`);
  return new Map(rows.map(row => [row.id, row]));
}

function scheduleFlags(db: Db, outflows: Recurrence[], asOf: string, timezone: string): RecurringFlag[] {
  const flags: RecurringFlag[] = [];
  const byMerchant = Map.groupBy(outflows, row => merchant(row.accountId, row.payeeName));
  const excluded = [...byMerchant.values()].filter(rows => rows.length > 1).flatMap(rows => rows.map(r => r.id));
  const charges = latestCharges(db, asOf, excluded);
  for (const row of outflows) {
    const ambiguous = byMerchant.get(merchant(row.accountId, row.payeeName))!.length > 1;
    const latest = charges.get(row.id);
    if (row.cadence === "once" || (ambiguous && !latest)) continue;
    const expectedCents = -row.amountCents;
    if (latest && Math.abs(latest.amountCents - row.amountCents) * 100 > PRICE_CHANGE_PERCENT * expectedCents) {
      flags.push({
        kind: "price_change", recurrenceId: row.id, payeeName: row.payeeName, expectedCents,
        latestCents: -latest.amountCents, latestDate: latest.date,
        annualChangeCents: (row.amountCents - latest.amountCents) * paymentsPerYear(row.cadence),
      });
    }
    // Measured back from asOf itself, not snapped to the schedule's anchor day.
    const expectedSince = stepDue({ cadence: row.cadence, anchorDay: null }, asOf, -STALE_INTERVALS);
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

/** Advisory only. Every outgoing schedule feeds the history; flags compare charges by payee, so they need one. */
export function recurringReport(db: Db, asOf: string, timezone: string): RecurringReport {
  const rows = db.select().from(recurrences).where(eq(recurrences.active, true)).orderBy(asc(recurrences.id)).all();
  const outflows = rows.filter((row) => row.amountCents < 0);
  return {
    asOf,
    upcoming: upcomingOccurrences(db, rows, asOf),
    // A one-off is not a regular cost, and paying a shop once doesn't track its monthly charge.
    monthly: monthlyHistory(db, outflows.filter(row => row.cadence !== "once"), asOf),
    suggestions: suggestions(db, rows.filter(row => row.cadence !== "once"), asOf),
    flags: scheduleFlags(db, outflows.filter(row => row.payeeName !== null), asOf, timezone),
  };
}

function merchant(accountId: string, name: string | null) {
  return JSON.stringify([accountId, normalizePayeeKey(name)]);
}

// A suggestion needs three consecutive months at the same price, with no intervening charges.
function suggestions(db: Db, schedules: Recurrence[], asOf: string): SuggestedBill[] {
  const tracked = new Set(schedules.map(r => merchant(r.accountId, r.payeeName ?? r.name)));
  // A bill's own payments can carry another payee: "Rent" paid to "Maple Court Apartments".
  for (const row of db.selectDistinct({ accountId: transactions.accountId, payeeName: transactions.payeeName }).from(transactions)
    .innerJoin(recurrences, eq(recurrences.id, transactions.recurrenceId))
    .where(and(eq(recurrences.active, true), ne(recurrences.cadence, "once"), isNotNull(transactions.payeeName))).all()) tracked.add(merchant(row.accountId, row.payeeName));
  const charges = db.select({ accountId: transactions.accountId, categoryId: transactions.categoryId,
    payeeName: transactions.payeeName, amountCents: transactions.amountCents, date: transactions.date })
    .from(transactions).innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(eq(accounts.archived, false), isNull(transactions.recurrenceId), outgoingPayment,
      gte(transactions.date, addDays(asOf, -100)), lte(transactions.date, asOf)))
    .orderBy(desc(transactions.date)).all();
  const results: SuggestedBill[] = [];
  const groups = Map.groupBy(charges, r => merchant(r.accountId, r.payeeName));
  // A bill saved without a payee, and with no charges under its own name, may be this merchant under another one.
  const unnamed = schedules.filter(r => r.cadence === "monthly" && r.payeeName === null && !groups.has(merchant(r.accountId, r.name)));
  for (const [key, group] of groups) {
    const [last, middle, first] = group;
    if (!last?.payeeName?.trim() || !middle || !first || tracked.has(key)) continue;
    const { accountId, categoryId, payeeName, amountCents } = last;
    if ([middle, first].some(c => c.amountCents !== amountCents || c.categoryId !== categoryId || c.payeeName !== payeeName)) continue;
    if (unnamed.some(r => r.accountId === accountId && r.categoryId === categoryId
      && Math.abs(r.amountCents - amountCents) * 20 <= Math.abs(r.amountCents))) continue;
    const anchorDay = Math.max(...[last, middle, first].map(r => Number(r.date.slice(8))));
    const due = (steps: number) => stepDue({ cadence: "monthly", anchorDay }, first.date, steps);
    if ([first, middle, last].some((r, i) => Math.abs(dayDiff(due(i), r.date)) > 2) || due(3) < asOf) continue;
    results.push({ accountId, categoryId, payeeName, amountCents, nextDueDate: due(3), firstDate: first.date });
  }
  return results;
}
