import { and, asc, eq, gt, gte, isNotNull, lte, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { periodFlows } from "../repos/overview.ts";
import { addDays, addMonths, dayDiff, lastDayOfMonth } from "../time.ts";
import { cardCosts } from "./card_costs.ts";
import { frozenCards, type FrozenCard } from "./frozen_cards.ts";
import { activityContributions } from "../transactions/activity_metrics.ts";

const PREVIOUS_CYCLES = 6;

/** A day past the month's length means its last day (statement day 31 lands on 30 April). */
export function billingDateIn(month: string, day: number): string {
  const last = lastDayOfMonth(month);
  return Number(last.slice(8)) < day ? last : `${month}-${String(day).padStart(2, "0")}`;
}

/** A statement date starts a cycle, which runs to the day before the next one. */
function openingMonth(date: string, statementDay: number): string {
  const month = date.slice(0, 7);
  return date >= billingDateIn(month, statementDay) ? month : addMonths(month, -1);
}

export interface CycleBounds {
  startDate: string;
  endDate: string;
}

export function cycleOpenedIn(month: string, statementDay: number): CycleBounds {
  return {
    startDate: billingDateIn(month, statementDay),
    endDate: addDays(billingDateIn(addMonths(month, 1), statementDay), -1),
  };
}

export function cycleContaining(date: string, statementDay: number): CycleBounds {
  return cycleOpenedIn(openingMonth(date, statementDay), statementDay);
}

/** A due day on or before the statement day falls in the following month. */
export function dueDateAfter(statementDate: string, paymentDueDay: number): string {
  const month = statementDate.slice(0, 7);
  const sameMonth = billingDateIn(month, paymentDueDay);
  return sameMonth > statementDate ? sameMonth : billingDateIn(addMonths(month, 1), paymentDueDay);
}

export type StatementStatus =
  | { kind: "paid" }
  | { kind: "due"; daysLeft: number }
  | { kind: "overdue"; daysOverdue: number }
  | { kind: "no_due_day" };

export interface CardCycle extends CycleBounds {
  spendingCents: number;
  current: boolean;
}

export interface CardStatement {
  accountId: string;
  name: string;
  statementDay: number;
  paymentDueDay: number | null;
  currentCycle: CycleBounds;
  lastStatement: {
    statementDate: string;
    dueDate: string | null;
    /** Transfers into the card from the statement date through asOf. */
    paymentCents: number;
    status: StatementStatus;
  };
}

export interface CardCycleReport extends CardStatement {
  cycles: CardCycle[];
  /** Interest and fees the card charged from costsSince through asOf. */
  costsYearToDateCents: number;
}

export interface CardCyclesResponse {
  asOf: string;
  /** 1 January of asOf's year. */
  costsSince: string;
  cards: CardCycleReport[];
  unconfigured: Array<{ accountId: string; name: string }>;
  /** Every open card a person froze, configured or not. */
  frozen: FrozenCard[];
}

function statusFor(asOf: string, dueDate: string | null, paymentCents: number): StatementStatus {
  if (paymentCents > 0) return { kind: "paid" };
  if (dueDate === null) return { kind: "no_due_day" };
  return asOf <= dueDate
    ? { kind: "due", daysLeft: dayDiff(dueDate, asOf) }
    : { kind: "overdue", daysOverdue: dayDiff(asOf, dueDate) };
}

/** Any amount counts: whether a payment landed, not whether it covered the statement. */
function paymentsInto(db: Db, accountId: string, startDate: string, endDate: string): number {
  return db.select({ cents: sql<number>`coalesce(sum(${transactions.amountCents}), 0)` })
    .from(transactions)
    .where(and(
      eq(transactions.accountId, accountId),
      isNotNull(transactions.transferGroupId),
      gt(transactions.amountCents, 0),
      gte(transactions.date, startDate),
      lte(transactions.date, endDate),
      activityContributions,
    ))
    .get()?.cents ?? 0;
}

export function cardStatements(db: Db, asOf: string): { cards: CardStatement[]; unconfigured: CardCyclesResponse["unconfigured"] } {
  const cards = db.select().from(accounts)
    .where(and(eq(accounts.kind, "credit_card"), eq(accounts.archived, false)))
    .orderBy(asc(accounts.sortOrder), asc(accounts.name))
    .all();
  const configured: CardStatement[] = [];
  const unconfigured: CardCyclesResponse["unconfigured"] = [];
  for (const card of cards) {
    if (card.statementDay === null) {
      unconfigured.push({ accountId: card.id, name: card.name });
      continue;
    }
    const currentCycle = cycleContaining(asOf, card.statementDay);
    const statementDate = currentCycle.startDate;
    const dueDate = card.paymentDueDay === null ? null : dueDateAfter(statementDate, card.paymentDueDay);
    const paymentCents = paymentsInto(db, card.id, statementDate, asOf);
    configured.push({
      accountId: card.id,
      name: card.name,
      statementDay: card.statementDay,
      paymentDueDay: card.paymentDueDay,
      currentCycle,
      lastStatement: { statementDate, dueDate, paymentCents, status: statusFor(asOf, dueDate, paymentCents) },
    });
  }
  return { cards: configured, unconfigured };
}

export function cardCycles(db: Db, asOf: string): CardCyclesResponse {
  const { cards, unconfigured } = cardStatements(db, asOf);
  const costsSince = `${asOf.slice(0, 4)}-01-01`;
  const costs = new Map(cardCosts(db, costsSince, asOf).cards.map((card) => [card.accountId, card.totalCents]));
  return {
    asOf,
    costsSince,
    cards: cards.map((card) => {
      const currentMonth = openingMonth(asOf, card.statementDay);
      const cycles: CardCycle[] = [];
      for (let offset = PREVIOUS_CYCLES; offset >= 0; offset--) {
        const bounds = cycleOpenedIn(addMonths(currentMonth, -offset), card.statementDay);
        // Counted through asOf only, so a future-dated row is not shown as spent.
        const countedEnd = offset === 0 ? asOf : bounds.endDate;
        const { flows } = periodFlows(db, bounds.startDate, countedEnd, { accountIds: [card.accountId] });
        cycles.push({ ...bounds, spendingCents: flows.spendingCents, current: offset === 0 });
      }
      const { lastStatement, ...rest } = card;
      return { ...rest, cycles, lastStatement, costsYearToDateCents: costs.get(card.accountId) ?? 0 };
    }),
    unconfigured,
    frozen: frozenCards(db, asOf),
  };
}
