import { and, eq, inArray, lt, ne, sql } from "drizzle-orm";

import { withBalances } from "../accounts/balances.ts";
import { accountGroup } from "../accounts/kinds.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import type { Db } from "../db/index.ts";
import { accounts, budgets, smsCaptures, transactions } from "../db/schema.ts";
import { monthContaining, monthWindow } from "../month.ts";
import { cardStatements, dueDateAfter } from "../reports/card_cycles.ts";
import { netPosition } from "../reports/net_position.ts";
import { addDays, addMonths, dayDiff, todayInTimezone } from "../time.ts";
import { computeAgeOfMoney } from "./age_of_money.ts";
import { computeBudgetPlan } from "./budget.ts";
import { periodFlows } from "./overview.ts";
import { salaryDay } from "./salary_day.ts";

const RUNWAY_MONTHS = 3;

export type ReadyToAssignState = "unassigned" | "assigned" | "over_assigned";

/** An overdue bill is "overdue" whatever the envelope holds; an off-budget card is "not_in_plan". */
export type CardBillState = "overdue" | "short" | "covered" | "not_in_plan";

export interface CardBill {
  accountId: string;
  name: string;
  dueDate: string;
  /** What the card owes now: its balance, as a positive amount. */
  owedCents: number;
  /** The card's payment envelope Available. Null for an off-budget card, which has none. */
  envelopeAvailableCents: number | null;
  /** Zero means covered. */
  shortCents: number;
  state: CardBillState;
}

/** One server answer for "Where you stand", so no client adds up a rule. */
/** Days without a stored bank message before capture counts as quiet: the household's banks text most days. */
export const CAPTURE_QUIET_DAYS = 3;

export type CaptureState = "never" | "quiet" | "active";

export function computeStanding(db: Db, today: string, timezone: string) {
  const startDay = salaryDay(db);
  const month = monthContaining(today, startDay);
  const plan = computeBudgetPlan(db, month, today);
  const planCategories = plan.groups.flatMap((group) => group.categories);
  const nextSalaryDate = addDays(plan.period.endDate, 1);

  const overspent = planCategories.filter((category) => category.status === "overspent" || category.status === "overspent_card")
    .map((category) => ({ categoryId: category.categoryId, name: category.categoryName, availableCents: category.availableCents }));
  // A card payment envelope holds money already spent on the card, so it is not money left to spend.
  const leftToSpendCents = planCategories
    .filter((category) => !category.isCreditCardPayment && category.availableCents > 0)
    .reduce((total, category) => total + category.availableCents, 0);
  const underfundedCount = planCategories.filter((category) => category.status === "underfunded").length;

  const balances = withBalances(db, db.select().from(accounts).all());
  // Runway reads liquid on-budget cash net of card debt; a loan is long-term debt and an archived account is shut.
  let liquidCents = 0;
  for (const account of balances) {
    const group = accountGroup(account.kind);
    if (account.onBudget && !account.archived && (group === "cash" || group === "credit")) liquidCents += account.balancePlanCents;
  }

  const balanceById = new Map(balances.map((row) => [row.id, row]));
  const availableByCategory = new Map(planCategories.map((category) => [category.categoryId, category.availableCents]));
  const statements = cardStatements(db, today).cards;
  const unpaidActivityCents = activityBeforeStatement(db, statements
    .filter((card) => card.lastStatement.status.kind !== "paid")
    .map((card) => ({ accountId: card.accountId, statementDate: card.lastStatement.statementDate })));
  const cardBills: CardBill[] = [];
  for (const card of statements) {
    const account = balanceById.get(card.accountId);
    if (account === undefined || card.paymentDueDay === null) continue;
    const { lastStatement } = card;
    let dueDate: string | null;
    let owedCents: number;
    if (lastStatement.status.kind === "paid") {
      dueDate = dueDateAfter(addDays(card.currentCycle.endDate, 1), card.paymentDueDay);
      owedCents = -account.balancePlanCents;
    } else {
      // An unpaid statement owes its closing balance; later purchases are the next bill.
      dueDate = lastStatement.dueDate;
      owedCents = -(account.openingBalancePlanCents + (unpaidActivityCents.get(card.accountId) ?? 0));
    }
    if (dueDate === null || dueDate >= nextSalaryDate || owedCents <= 0) continue;
    const envelopeAvailableCents = account.onBudget
      ? availableByCategory.get(canonicalCreditCardPaymentCategoryId(card.accountId)) ?? 0
      : null;
    const shortCents = Math.max(0, owedCents - Math.max(0, envelopeAvailableCents ?? 0));
    const state: CardBillState = dueDate < today ? "overdue"
      : envelopeAvailableCents === null ? "not_in_plan"
        : shortCents > 0 ? "short" : "covered";
    cardBills.push({
      accountId: card.accountId, name: card.name, dueDate, owedCents, envelopeAvailableCents, shortCents, state,
    });
  }
  cardBills.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.name.localeCompare(b.name));

  // Complete months with spending rows only: a month before the ledger starts is not proof of zero spending.
  const spendingMonths: number[] = [];
  for (let back = 1; back <= RUNWAY_MONTHS; back++) {
    const window = monthWindow(addMonths(month, -back), startDay);
    const result = periodFlows(db, window.startDate, window.endDate);
    if (result.spendingContributionCount > 0) spendingMonths.push(result.flows.spendingCents);
  }
  const averageMonthlySpendingCents = spendingMonths.length === 0
    ? null
    : Math.round(spendingMonths.reduce((total, cents) => total + cents, 0) / spendingMonths.length);
  const runwayMonths = averageMonthlySpendingCents === null || averageMonthlySpendingCents <= 0
    ? null
    : Math.floor((Math.max(0, liquidCents) * 10) / averageMonthlySpendingCents) / 10;

  const position = netPosition(db, today);
  return {
    month,
    today,
    nextSalaryDate,
    readyToAssign: {
      cents: plan.readyToAssign,
      state: (plan.readyToAssign > 0 ? "unassigned" : plan.readyToAssign < 0 ? "over_assigned" : "assigned") satisfies ReadyToAssignState,
    },
    spending: { spentCents: plan.totals.spendingCents, leftCents: leftToSpendCents },
    actions: {
      overspent: { cents: overspent.reduce((total, row) => total - row.availableCents, 0), categories: overspent },
      underfunded: { count: underfundedCount, cents: plan.underfundedCents },
      cardBills,
      bankMessages: { count: waitingBankMessages(db) },
    },
    capture: captureHealth(db, today, timezone),
    runway: {
      months: runwayMonths,
      averageMonthlySpendingCents,
      basisMonths: spendingMonths.length,
      ageOfMoneyDays: computeAgeOfMoney(db, today).days,
    },
    netPosition: { assetsCents: position.assetsCents, debtsCents: position.debtsCents, netCents: position.netCents },
    setup: setupState(db),
  };
}

export interface SetupState {
  hasAccount: boolean;
  hasAssigned: boolean;
  hasTransaction: boolean;
}

function setupState(db: Db): SetupState {
  const exists = (query: { get(): unknown }) => query.get() !== undefined;
  return {
    hasAccount: exists(db.select({ id: accounts.id }).from(accounts).where(eq(accounts.archived, false)).limit(1)),
    hasAssigned: exists(db.select({ month: budgets.month }).from(budgets).where(ne(budgets.assignedCents, 0)).limit(1)),
    hasTransaction: exists(db.select({ id: transactions.id }).from(transactions).limit(1)),
  };
}

/** When a bank message last reached the server, so a phone can say capture looks off without counting anything itself. */
function captureHealth(db: Db, today: string, timezone: string) {
  const latest = db.select({ receivedAt: sql<number | null>`MAX(${smsCaptures.receivedAt})` }).from(smsCaptures).get()?.receivedAt ?? null;
  if (latest === null) return { lastReceivedAt: null, daysSince: null, state: "never" as CaptureState };
  const daysSince = Math.max(0, dayDiff(today, todayInTimezone(timezone, new Date(latest))));
  return { lastReceivedAt: latest, daysSince, state: (daysSince >= CAPTURE_QUIET_DAYS ? "quiet" : "active") as CaptureState };
}

/** Captures the server could not book: the same set `GET /captures` lists by default. */
function waitingBankMessages(db: Db): number {
  return db.select({ count: sql<number>`COUNT(*)` }).from(smsCaptures)
    .where(inArray(smsCaptures.status, ["pending", "unreadable"])).get()?.count ?? 0;
}

export type Standing = ReturnType<typeof computeStanding>;

/** Plan-currency sum of each card's rows before its statement date; plus the opening balance it is the statement's closing balance. */
function activityBeforeStatement(db: Db, cards: Array<{ accountId: string; statementDate: string }>): Map<string, number> {
  if (cards.length === 0) return new Map();
  const statementDate = sql.join([
    sql`CASE ${transactions.accountId}`,
    ...cards.map((card) => sql`WHEN ${card.accountId} THEN ${card.statementDate}`),
    sql`END`,
  ], sql` `);
  const rows = db.select({
    accountId: transactions.accountId,
    cents: sql<number>`COALESCE(SUM(${transactions.planAmountCents}), 0)`,
  }).from(transactions)
    .where(and(inArray(transactions.accountId, cards.map((card) => card.accountId)),
      lt(transactions.date, statementDate)))
    .groupBy(transactions.accountId)
    .all();
  return new Map(rows.map((row) => [row.accountId, row.cents]));
}
