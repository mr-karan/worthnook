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
import { billLedger, hasEnded, type Occurrence, stepDue } from "./schedule.ts";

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
  canMarkPaid: boolean;
  paymentOptions?: Occurrence["paymentOptions"];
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
  /** "linked": the row carries the bill's id. "payee": an unlinked row with the bill's account, payee and amount. */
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
 * Active outgoing bills and those whose last payment is made, in non-negative minor units.
 * committedCents = paidCents + overdueCents + dueSoonCents + upcomingCents: what this month's bills
 * ask for, paid or not. Each part is the sum of its list's rows (overdue and due_soon rows share `dueSoon`),
 * less any `dueSoon` row that falls in the next month.
 */
export interface BillsTotals {
  committedCents: number;
  unpaidCents: number;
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
  /** Overdue, then due within DUE_SOON_DAYS of today even past the current month's end, soonest first. */
  dueSoon: DueBill[];
  /** Due later this month, soonest first. */
  upcoming: DueBill[];
  /** Payments dated inside the month, oldest first. */
  paidThisMonth: PaidBill[];
  /** `ended`: nothing is left to pay, as opposed to paused. */
  otherBills: (BillView & { ended: boolean })[];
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

export function computeBillsSummary(db: Db, month: string, today: string): BillsSummary {
  return planAndBills(db, month, today).bills;
}

/** One schedule for both the plan and its reminders, including bills just beyond month end. */
export function planAndBills(db: Db, month: string, today: string): { budget: BudgetPlan; bills: BillsSummary } {
  const startDay = salaryDay(db);
  const { startDate, endDate } = monthWindow(month, startDay);
  const isCurrent = month === monthContaining(today, startDay);
  const reminderEnd = addDays(today, REMINDER_DAYS - 1);
  const all = listBills(db);
  const outgoing = all.filter((bill) => bill.active && bill.amountCents < 0);
  const views = new Map(outgoing.map((bill) => [bill.id, bill]));
  const ledger = billLedger(db, endDate > reminderEnd ? endDate : reminderEnd, today, outgoing);
  const plan = computeBudgetPlan(db, month, today, ledger.open);
  const money = envelopes(plan);

  const dueRow = (o: Occurrence): DueBill => {
    const bill = views.get(o.bill.id)!;
    const amountCents = -bill.amountCents;
    const shortCents = money.take(bill.categoryId, amountCents);
    return {
      bill,
      dueDate: o.dueDate,
      canMarkPaid: o.canMarkPaid,
      paymentOptions: o.paymentOptions,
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
  const soonNow = due.filter((row) => row.status !== "upcoming");
  const dueSoon = isCurrent ? [...soonNow, ...later.filter((row) => row.status === "due_soon")] : soonNow;
  const upcoming = due.filter((row) => row.status === "upcoming");
  // The last payment of a bill ends it, and still counts as paid this month.
  for (const bill of all) if (!bill.active && bill.amountCents < 0 && hasEnded(bill, 0, today)) views.set(bill.id, bill);
  const paidThisMonth = paidInWindow(db, views, ledger.matches, startDate, endDate);
  const shown = new Set([...due, ...dueSoon, ...paidThisMonth].map((row) => row.bill.id));

  const sum = (rows: { amountCents: number }[]) => rows.reduce((total, row) => total + row.amountCents, 0);
  const paidCents = paidThisMonth.reduce((total, row) => total + row.paidAmountCents, 0);
  const overdueCents = sum(soonNow.filter((row) => row.status === "overdue"));
  const dueSoonCents = sum(soonNow.filter((row) => row.status === "due_soon"));
  const upcomingCents = sum(upcoming);
  const unpaidCents = overdueCents + dueSoonCents + upcomingCents;

  const bills: BillsSummary = {
    month,
    today,
    period: { startDate, endDate },
    totals: { committedCents: paidCents + unpaidCents, unpaidCents, paidCents, overdueCents, dueSoonCents, upcomingCents },
    dueSoon,
    upcoming,
    paidThisMonth,
    otherBills: all.filter((bill) => !shown.has(bill.id))
      .map((bill) => ({ ...bill, ended: hasEnded(bill, ledger.matches.get(bill.id)?.length ?? 0, today) })),
    reminders: [
      ...[...due, ...later].filter((row) => row.dueDate >= today && row.dueDate <= reminderEnd).map(billReminder(today)),
      ...cardReminders(db, money, today, reminderEnd),
    ].sort((a, b) => a.remindDate.localeCompare(b.remindDate) || a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id)),
  };
  return { budget: plan, bills };
}

/** Linked payments of active or ended outgoing bills, and the unlinked rows `billLedger` matched by payee, dated inside the window. */
function paidInWindow(db: Db, views: Map<string, BillView>, matches: Map<string, string[]>, startDate: string, endDate: string): PaidBill[] {
  if (!views.size) return [];
  const byPayee = new Map<string, string>();
  for (const [billId, ids] of matches) for (const id of ids) byPayee.set(id, billId);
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
      or(inArray(transactions.recurrenceId, [...views.keys()]), inArray(transactions.id, [...byPayee.keys()])),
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
export function cardPaymentsDue(db: Db, today: string, reminderEnd: string) {
  const cards = db.select().from(accounts)
    .where(and(eq(accounts.kind, "credit_card"), eq(accounts.archived, false), isNotNull(accounts.paymentDueDay))).all();
  // Every entry counts, as in the plan these amounts are set against.
  return withBalances(db, cards).flatMap(card => {
    if (card.balanceCents >= 0) return [];
    const schedule = { cadence: "monthly" as const, anchorDay: card.paymentDueDay };
    const thisMonth = stepDue(schedule, `${today.slice(0, 7)}-01`, 0);
    const dueDate = thisMonth >= today ? thisMonth : stepDue(schedule, thisMonth);
    if (dueDate > reminderEnd) return [];
    return [{ id: card.id, name: card.name, dueDate, amountCents: -card.balanceCents,
      categoryId: canonicalCreditCardPaymentCategoryId(card.id) }];
  }).sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
}

function cardReminders(db: Db, money: Envelopes, today: string, reminderEnd: string): BillReminder[] {
  return cardPaymentsDue(db, today, reminderEnd).map(card => {
    const { amountCents, dueDate } = card;
    const remindDate = addDays(dueDate, -CARD_REMIND_DAYS_BEFORE);
    const shortCents = Math.max(0, amountCents - Math.max(0, money.available(card.categoryId) ?? 0));
    return {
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
    };
  });
}
