import { and, asc, eq, gte, inArray, isNotNull, lte, or } from "drizzle-orm";

import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import { withBalances } from "../accounts/balances.ts";
import type { Db } from "../db/index.ts";
import { accounts, categories, transactions } from "../db/schema.ts";
import { salaryDay } from "../ledger/settings.ts";
import { monthContaining, monthWindow } from "../month.ts";
import { type BudgetPlan, computeBudgetPlan } from "../repos/budget.ts";
import { addDays, dayDiff } from "../time.ts";
import { type BillView, listBills } from "./bills.ts";
import { billLedger, type Occurrence, type PayeePayment, stepDue } from "./schedule.ts";

/** A bill is due soon from today through this many days ahead. */
export const DUE_SOON_DAYS = 7;
/** Reminders cover occurrences due from today through this many days ahead, exclusive. */
export const REMINDER_DAYS = 30;
const CARD_REMIND_DAYS_BEFORE = 3;

export type DueStatus = "overdue" | "due_soon" | "upcoming";

/** One unpaid occurrence. Cents here are non-negative magnitudes; `bill.amountCents` keeps its sign. */
export interface DueBill {
  bill: BillView;
  dueDate: string;
  /** Negative when overdue. */
  daysUntilDue: number;
  status: DueStatus;
  amountCents: number;
  /** The category envelope's Available this month; null for a bill with no category. */
  envelopeAvailableCents: number | null;
  categoryName: string | null;
  accountName: string;
  /** The envelope still holds this occurrence after the earlier-due bills in it took their share. */
  covered: boolean;
  shortCents: number;
}

export interface PaidBill {
  bill: BillView;
  transactionId: string;
  paidDate: string;
  paidAmountCents: number;
  /** "linked": the row carries the bill's id. "payee": an unlinked row with the bill's account and payee. */
  matchedBy: "linked" | "payee";
  accountName: string;
  categoryName: string | null;
}

export interface BillReminder {
  /** Stable per occurrence, so a scheduler can replace its notification in place. */
  id: string;
  kind: "bill" | "card";
  /** The bill id, or the card's account id. */
  sourceId: string;
  title: string;
  dueDate: string;
  remindDate: string;
  amountCents: number;
  covered: boolean;
  shortCents: number;
  categoryName: string | null;
}

/**
 * Active outgoing bills only, in non-negative minor units.
 * committedCents = paidCents + overdueCents + dueSoonCents + upcomingCents: what this month's bills
 * ask for, paid or not. Each part is the sum of its list's rows (overdue and due_soon rows share `dueSoon`).
 */
export interface BillsTotals {
  committedCents: number;
  paidCents: number;
  overdueCents: number;
  dueSoonCents: number;
  upcomingCents: number;
}

export interface BillsSummary {
  month: string;
  today: string;
  period: { startDate: string; endDate: string };
  totals: BillsTotals;
  /** Overdue, then due within DUE_SOON_DAYS of today, soonest first. */
  dueSoon: DueBill[];
  /** Due later this month, soonest first. */
  upcoming: DueBill[];
  /** Payments dated inside the month, oldest first. */
  paidThisMonth: PaidBill[];
  /** Bills and card payments due from today through REMINDER_DAYS ahead, whatever the month. */
  reminders: BillReminder[];
}

interface Envelopes {
  available(categoryId: string | null): number | null;
  /** Takes `cents` from the category's remaining Available; returns the part it could not cover. */
  take(categoryId: string | null, cents: number): number;
}

function envelopes(plan: BudgetPlan): Envelopes {
  const available = new Map(plan.groups.flatMap((group) => group.categories.map((row) => [row.categoryId, row.availableCents] as const)));
  const remaining = new Map(available);
  return {
    available: (categoryId) => (categoryId === null ? null : available.get(categoryId) ?? null),
    take: (categoryId, cents) => {
      const left = categoryId === null ? 0 : Math.max(0, remaining.get(categoryId) ?? 0);
      if (categoryId !== null) remaining.set(categoryId, left - Math.min(left, cents));
      return Math.max(0, cents - left);
    },
  };
}

function statusOf(dueDate: string, today: string): DueStatus {
  if (dueDate < today) return "overdue";
  return dayDiff(dueDate, today) <= DUE_SOON_DAYS ? "due_soon" : "upcoming";
}

/**
 * The month's bills, read without writing (beyond the plan's card payment envelopes).
 * The month's rows are its unpaid occurrences due inside it; the current month also carries every
 * earlier unpaid occurrence as overdue. A bill booked by hand without mark-paid still counts as paid
 * when its row carries the bill's account and payee (see `billLedger`). Coverage reads this month's
 * envelopes, so a reminder past the month's end is covered by what this month leaves over.
 */
export function computeBillsSummary(db: Db, month: string, today: string, plan = computeBudgetPlan(db, month, today)): BillsSummary {
  const startDay = salaryDay(db);
  const { startDate, endDate } = monthWindow(month, startDay);
  const isCurrent = month === monthContaining(today, startDay);
  const reminderEnd = addDays(today, REMINDER_DAYS - 1);
  const views = new Map(listBills(db).map((view) => [view.id, view]));
  const ledger = billLedger(db, endDate > reminderEnd ? endDate : reminderEnd);
  const money = envelopes(plan);

  const dueRow = (o: Occurrence): DueBill => {
    const bill = views.get(o.bill.id)!;
    const amountCents = -bill.amountCents;
    const shortCents = money.take(bill.categoryId, amountCents);
    return {
      bill,
      dueDate: o.dueDate,
      daysUntilDue: dayDiff(o.dueDate, today),
      status: statusOf(o.dueDate, today),
      amountCents,
      envelopeAvailableCents: money.available(bill.categoryId),
      categoryName: bill.categoryName,
      accountName: bill.accountName,
      covered: shortCents === 0,
      shortCents,
    };
  };
  const inMonth = (o: Occurrence) => o.dueDate <= endDate && (o.dueDate >= startDate || isCurrent);
  const due = ledger.open.filter(inMonth).map(dueRow);
  const later = ledger.open.filter((o) => !inMonth(o) && o.dueDate >= today && o.dueDate <= reminderEnd).map(dueRow);
  const dueSoon = due.filter((row) => row.status !== "upcoming");
  const upcoming = due.filter((row) => row.status === "upcoming");
  const paidThisMonth = paidInWindow(db, views, ledger.payeePaid, startDate, endDate);

  const sum = (rows: { amountCents: number }[]) => rows.reduce((total, row) => total + row.amountCents, 0);
  const paidCents = paidThisMonth.reduce((total, row) => total + row.paidAmountCents, 0);
  const overdueCents = sum(dueSoon.filter((row) => row.status === "overdue"));
  const dueSoonCents = sum(dueSoon.filter((row) => row.status === "due_soon"));
  const upcomingCents = sum(upcoming);

  return {
    month,
    today,
    period: { startDate, endDate },
    totals: { committedCents: paidCents + overdueCents + dueSoonCents + upcomingCents, paidCents, overdueCents, dueSoonCents, upcomingCents },
    dueSoon,
    upcoming,
    paidThisMonth,
    reminders: [
      ...[...due, ...later].filter((row) => row.dueDate >= today && row.dueDate <= reminderEnd).map(billReminder(today)),
      ...cardReminders(db, money, today, reminderEnd),
    ].sort((a, b) => a.remindDate.localeCompare(b.remindDate) || a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id)),
  };
}

/** Linked payments of active outgoing bills, and the unlinked rows `billLedger` matched by payee, dated inside the window. */
function paidInWindow(db: Db, views: Map<string, BillView>, payeePaid: PayeePayment[], startDate: string, endDate: string): PaidBill[] {
  const billIds = [...views.values()].filter((bill) => bill.active && bill.amountCents < 0).map((bill) => bill.id);
  const byPayee = new Map(payeePaid.map((row) => [row.transaction.id, row.bill.id]));
  if (billIds.length === 0) return [];
  return db.select({
    id: transactions.id,
    recurrenceId: transactions.recurrenceId,
    date: transactions.date,
    amountCents: transactions.amountCents,
    accountName: accounts.name,
    categoryName: categories.name,
  }).from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(and(
      gte(transactions.date, startDate),
      lte(transactions.date, endDate),
      or(inArray(transactions.recurrenceId, billIds), inArray(transactions.id, [...byPayee.keys()])),
    ))
    .orderBy(asc(transactions.date), asc(transactions.createdAt), asc(transactions.id))
    .all()
    .map((row) => {
      const billId = row.recurrenceId ?? byPayee.get(row.id)!;
      return {
        bill: views.get(billId)!,
        transactionId: row.id,
        paidDate: row.date,
        paidAmountCents: Math.abs(row.amountCents),
        matchedBy: row.recurrenceId === null ? "payee" as const : "linked" as const,
        accountName: row.accountName,
        categoryName: row.categoryName,
      };
    });
}

function billReminder(today: string) {
  return (row: DueBill): BillReminder => {
    const remindDate = addDays(row.dueDate, -row.bill.remindDaysBefore);
    return {
      id: `bill:${row.bill.id}:${row.dueDate}`,
      kind: "bill",
      sourceId: row.bill.id,
      title: row.bill.name,
      dueDate: row.dueDate,
      remindDate: remindDate < today ? today : remindDate,
      amountCents: row.amountCents,
      covered: row.covered,
      shortCents: row.shortCents,
      categoryName: row.categoryName,
    };
  };
}

/** The next payment due date of every open card that owes money, covered by its payment envelope. */
function cardReminders(db: Db, money: Envelopes, today: string, reminderEnd: string): BillReminder[] {
  const cards = db.select().from(accounts)
    .where(and(eq(accounts.kind, "credit_card"), eq(accounts.archived, false), isNotNull(accounts.paymentDueDay))).all();
  return withBalances(db, cards).flatMap((card): BillReminder[] => {
    if (card.balanceCents >= 0) return [];
    const schedule = { cadence: "monthly" as const, anchorDay: card.paymentDueDay };
    const thisMonth = stepDue(schedule, `${today.slice(0, 7)}-01`, 0);
    const dueDate = thisMonth >= today ? thisMonth : stepDue(schedule, thisMonth);
    if (dueDate > reminderEnd) return [];
    const amountCents = -card.balanceCents;
    const remindDate = addDays(dueDate, -CARD_REMIND_DAYS_BEFORE);
    const shortCents = Math.max(0, amountCents - Math.max(0, money.available(canonicalCreditCardPaymentCategoryId(card.id)) ?? 0));
    return [{
      id: `card:${card.id}:${dueDate}`,
      kind: "card",
      sourceId: card.id,
      title: `${card.name} payment`,
      dueDate,
      remindDate: remindDate < today ? today : remindDate,
      amountCents,
      covered: shortCents === 0,
      shortCents,
      categoryName: card.name,
    }];
  });
}
