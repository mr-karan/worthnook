import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import {
  type Budget,
  accounts,
  budgets,
  categories,
  categoryTargets,
  categoryGroups,
  transactions,
} from "../db/schema.ts";
import {
  canonicalCreditCardPaymentCategoryId,
  canonicalCreditCardPaymentsGroupId,
} from "../canonical_ids.ts";
import { billLedger, type Occurrence } from "../bills/schedule.ts";
import { isOrdinaryFlow } from "../transactions/predicates.ts";
import { type DbOrTx, recordCommand } from "./command.ts";
import { householdMonth, monthContaining, monthKeySql, monthWindow } from "../month.ts";
import { addMonths, monthsBetween } from "../time.ts";
import { type CardSpend, type MonthMap, rollEnvelopes } from "../budget/rollover.ts";
import { spendProgress, type SpendProgress } from "../budget/spend.ts";
import { salaryDay } from "../ledger/settings.ts";
import { budgetReadWindow } from "./budget_window.ts";
import { DomainError } from "../errors.ts";
import {
  type CategoryStatus,
  type CategoryTarget,
  type TargetProgress,
  categoryStatus,
  targetFromRow,
  targetProgress,
  hasStarted,
} from "../budget/targets.ts";

/** A category that is missing or in an income group is not an envelope. */
export class CategoryNotFoundError extends DomainError {
  constructor(categoryId: string) {
    super(`Category not found: ${categoryId}`, 404, "category_not_found");
  }
}

export interface BudgetCategoryPlan {
  categoryId: string;
  categoryName: string;
  assignedCents: number;
  activityCents: number;
  availableCents: number;
  // Activity negated; zero for a card payment envelope, whose activity is a derived move, not spend.
  spendingCents: number;
  // Assigned minus spendingCents with no carryover; availableCents is the rolling balance.
  monthLeftCents: number;
  // Unpaid bill occurrences still ahead this month (>= 0), as the Bills summary counts them.
  upcomingCents: number;
  isCreditCardPayment: boolean;
  /** The part of a negative Available caused by cash spending; it comes out of Ready to Assign next month. */
  cashOverspentCents: number;
  /** The part of a negative Available caused by card spending; it stays card debt and never reaches the payment envelope. */
  creditOverspentCents: number;
  /** The target for this month, or the next one to start. */
  target: CategoryTarget | null;
  /** Targets that follow it, earliest first. */
  laterTargets?: CategoryTarget[];
  targetProgress: TargetProgress | null;
  status: CategoryStatus;
  spend: SpendProgress;
}

export interface BudgetPlanTotals {
  assignedCents: number;
  activityCents: number;
  spendingCents: number;
  monthLeftCents: number;
  availableCents: number;
}

export interface BudgetGroupPlan {
  groupId: string;
  groupName: string;
  categories: BudgetCategoryPlan[];
  totals: BudgetPlanTotals;
}

/** Elapsed days are all of a past month and none of a future one. */
export interface BudgetPlanPeriod {
  startDate: string;
  endDate: string;
  elapsedDays: number;
  totalDays: number;
}

export interface BudgetPlan {
  month: string;
  period: BudgetPlanPeriod;
  readyToAssign: number;
  /** cashCents - availableCents - creditOverspentCents - laterAssignedCents = readyToAssign. */
  readyToAssignParts: { cashCents: number; availableCents: number; creditOverspentCents: number; laterAssignedCents: number };
  groups: BudgetGroupPlan[];
  totals: BudgetPlanTotals;
  /** Sum of neededCents over every target ("Cost to Be Me"). */
  targetsNeededCents: number;
  /** Sum of toGoCents: what Auto-Assign "Fund targets that need money" would add. */
  underfundedCents: number;
}

const CCPAY_GROUP_NAME = "Credit card payments";
// Sorts the payments group after the user's own groups.
const CCPAY_GROUP_SORT_ORDER = 1_000_000;

/** A payment envelope belongs to its card. Only write it inside a ledger command. */
export function saveCardEnvelope(tx: DbOrTx, card: Pick<PlanAccountRow, "id" | "name" | "sortOrder">) {
  const groupId = canonicalCreditCardPaymentsGroupId();
  tx.insert(categoryGroups).values({ id: groupId, name: CCPAY_GROUP_NAME, sortOrder: CCPAY_GROUP_SORT_ORDER })
    .onConflictDoNothing().run();
  const fields = { name: card.name, sortOrder: card.sortOrder, groupId };
  tx.insert(categories).values({ id: canonicalCreditCardPaymentCategoryId(card.id), ...fields })
    .onConflictDoUpdate({ target: categories.id, set: fields }).run();
}

/** cardAccountId null groups every non-card account together. */
export interface CategoryMonthActivity {
  categoryId: string;
  cardAccountId: string | null;
  month: string;
  netCents: number;
  grossCents: number;
}

export interface CategoryMonthAssigned {
  categoryId: string;
  month: string;
  assignedCents: number;
}

// Each card keeps its own group because the rollover splits card overspending by card.
export function categoryMonthFlows(
  db: Db,
  from: string,
  to: string,
  startDay: number,
): { activity: CategoryMonthActivity[]; assigned: CategoryMonthAssigned[] } {
  const txMonth = monthKeySql(transactions.date, startDay);
  const cardAccountId = sql<string | null>`CASE WHEN ${accounts.kind} = 'credit_card' THEN ${accounts.id} END`;
  const activity = db
    .select({
      categoryId: sql<string>`${transactions.categoryId}`,
      cardAccountId,
      month: txMonth,
      netCents: sql<number>`COALESCE(SUM(${transactions.amountCents}), 0)`,
      grossCents: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.amountCents} < 0 THEN -${transactions.amountCents} ELSE 0 END), 0)`,
    })
    .from(transactions)
    .innerJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(sql`${isOrdinaryFlow()} AND ${transactions.categoryId} IS NOT NULL AND ${transactions.date} >= ${monthWindow(from, startDay).startDate} AND ${transactions.date} <= ${monthWindow(to, startDay).endDate}`)
    .groupBy(transactions.categoryId, cardAccountId, txMonth)
    .all();
  const assigned = db
    .select({ categoryId: budgets.categoryId, month: budgets.month, assignedCents: budgets.assignedCents })
    .from(budgets)
    .where(sql`${budgets.month} >= ${from} AND ${budgets.month} <= ${to}`)
    .all();
  return { activity, assigned };
}

type PlanAccountRow = Pick<typeof accounts.$inferSelect, "id" | "name" | "kind" | "archived" | "sortOrder" | "openingBalanceCents">;

function planAccountRows(db: Db): PlanAccountRow[] {
  return db
    .select({
      id: accounts.id,
      name: accounts.name,
      kind: accounts.kind,
      archived: accounts.archived,
      sortOrder: accounts.sortOrder,
      openingBalanceCents: accounts.openingBalanceCents,
    })
    .from(accounts)
    .all();
}

export function loadPlanInputs(db: Db, month: string, today: string, openBills?: Occurrence[]) {
  const accountRows = planAccountRows(db);
  const cardRows = accountRows.filter((r) => r.kind === "credit_card");
  const budgetCashRows = accountRows.filter((r) => r.kind !== "credit_card");
  const startDay = salaryDay(db);
  const { startDate, endDate, budgetStartMonth, freshStartDate } = budgetReadWindow(db, month, startDay);

  // Income groups are not envelopes; their inflow lands in Ready to Assign.
  const catRows = db
    .select({
      categoryId: categories.id,
      categoryName: categories.name,
      groupId: categoryGroups.id,
      groupName: categoryGroups.name,
      groupSort: categoryGroups.sortOrder,
      catSort: categories.sortOrder,
    })
    .from(categories)
    .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(eq(categoryGroups.isIncome, false))
    .orderBy(categoryGroups.sortOrder, categories.sortOrder)
    .all();

  // Older ledgers may have a card without a persisted envelope. A read must not create one.
  const categoryById = new Map(catRows.map(row => [row.categoryId, row]));
  const paymentCategories = new Map<string, string>();
  for (const card of cardRows) {
    const categoryId = canonicalCreditCardPaymentCategoryId(card.id);
    const row = categoryById.get(categoryId);
    if (!row && card.archived) continue;
    paymentCategories.set(categoryId, card.id);
    if (row) row.categoryName = card.name;
    else catRows.push({ categoryId, categoryName: card.name, groupId: canonicalCreditCardPaymentsGroupId(),
      groupName: CCPAY_GROUP_NAME, groupSort: CCPAY_GROUP_SORT_ORDER, catSort: card.sortOrder });
  }

  // The rollover walks month by month because a negative balance resets instead of summing forward.
  const months = Array.from({ length: monthsBetween(budgetStartMonth, month) + 1 }, (_, i) => addMonths(budgetStartMonth, i));
  const isCard = sql`${accounts.kind} = 'credit_card'`;

  const addTo = (map: Map<string, MonthMap>, key: string, m: string, cents: number) => {
    let byMonth = map.get(key);
    if (!byMonth) { byMonth = new Map(); map.set(key, byMonth); }
    byMonth.set(m, (byMonth.get(m) ?? 0) + cents);
  };

  // Each category's targets from this month on, earliest first.
  const targetsByCat = new Map<string, CategoryTarget[]>();
  for (const row of db.select().from(categoryTargets)
    .where(or(isNull(categoryTargets.endMonth), gte(categoryTargets.endMonth, month))).orderBy(categoryTargets.startMonth).all()) {
    targetsByCat.set(row.categoryId, [...targetsByCat.get(row.categoryId) ?? [], targetFromRow(row)]);
  }
  // Extend the same grouped read for history and purchases before the first assignment.
  // Only the months array controls when rollover starts.
  const countPurchases = [...targetsByCat.values()].flat().some(t => t.kind === "by_date" && t.countPurchases);
  const historyStart = addMonths(month, -12);
  const from = countPurchases ? "0001-01" : budgetStartMonth < historyStart ? budgetStartMonth : historyStart;
  const flows = categoryMonthFlows(db, from, month, startDay);
  const activity = new Map<string, MonthMap>();
  const cashSpend = new Map<string, MonthMap>();
  const cardSpend = new Map<string, Map<string, Map<string, CardSpend>>>();
  for (const row of flows.activity) {
    addTo(activity, row.categoryId, row.month, row.netCents);
    if (row.cardAccountId !== null) {
      let byMonth = cardSpend.get(row.categoryId);
      if (!byMonth) { byMonth = new Map(); cardSpend.set(row.categoryId, byMonth); }
      let byCard = byMonth.get(row.month);
      if (!byCard) { byCard = new Map(); byMonth.set(row.month, byCard); }
      byCard.set(row.cardAccountId, { grossCents: row.grossCents, netCents: -row.netCents });
    } else {
      addTo(cashSpend, row.categoryId, row.month, row.grossCents);
    }
  }

  const assigned = new Map<string, MonthMap>();
  for (const row of flows.assigned) addTo(assigned, row.categoryId, row.month, row.assignedCents);

  // Only cash to card payments count: card to card transfers move debt.
  const payments = new Map<string, MonthMap>();
  if (cardRows.length && budgetCashRows.length) {
    const txMonth = monthKeySql(transactions.date, startDay);
    for (const row of db
      .select({ accountId: transactions.accountId, month: txMonth, cents: sql<number>`SUM(${transactions.amountCents})` })
      .from(transactions)
      .innerJoin(accounts, eq(transactions.accountId, accounts.id))
      .where(sql`${isCard} AND ${transactions.transferGroupId} IS NOT NULL AND ${transactions.amountCents} > 0 AND ${transactions.date} >= ${freshStartDate} AND ${transactions.date} <= ${endDate} AND ${inArray(transactions.transferAccountId, budgetCashRows.map((r) => r.id))}`)
      .groupBy(transactions.accountId, txMonth)
      .all()) {
      addTo(payments, row.accountId, row.month, row.cents);
    }
  }

  // Card debt is not cash: the budgeted part sits in the payment envelope, the rest is debt the plan does not hold.
  const cashOpeningCents = budgetCashRows.reduce((sum, r) => sum + r.openingBalanceCents, 0);
  const cashActivityCents =
    db
      .select({ cents: sql<number>`COALESCE(SUM(${transactions.amountCents}), 0)` })
      .from(transactions)
      .innerJoin(accounts, eq(transactions.accountId, accounts.id))
      // Bounded by the plan month's end so a past month's Ready to Assign ignores later money.
      .where(sql`NOT ${isCard} AND ${transactions.date} <= ${endDate}`)
      .get()?.cents ?? 0;
  const cashCents = cashOpeningCents + cashActivityCents;

  // Unpaid bill occurrences still ahead this month; the current month drops those dated before today.
  const currentMonth = monthContaining(today, startDay);
  const upcomingFrom = month === currentMonth && today > startDate ? today : startDate;
  const upcomingByCat = new Map<string, number>();
  for (const { bill, dueDate } of openBills ?? billLedger(db, endDate, today).open) {
    if (dueDate < upcomingFrom || dueDate > endDate || bill.categoryId === null) continue;
    upcomingByCat.set(bill.categoryId, (upcomingByCat.get(bill.categoryId) ?? 0) - bill.amountCents);
  }

  // Money assigned to a later month already has a job; a past month's figure ignores later money, as its cash does.
  const laterAssignedCents = month < currentMonth ? 0 : db
    .select({ cents: sql<number>`COALESCE(SUM(${budgets.assignedCents}), 0)` })
    .from(budgets)
    .where(and(sql`${budgets.month} > ${month}`, inArray(budgets.categoryId, catRows.map((r) => r.categoryId))))
    .get()?.cents ?? 0;

  return { month, today, startDay, startDate, endDate, cashCents, laterAssignedCents, catRows, upcomingByCat,
    targetsByCat, paymentCategories, months, assigned, activity, cashSpend, cardSpend, payments, flows } as const;
}

export function computeBudgetPlan(db: Db, month: string, today: string, openBills?: Occurrence[], overrides?: ReadonlyMap<string, number>) {
  return projectPlan(loadPlanInputs(db, month, today, openBills), overrides);
}

export function projectPlan(inputs: ReturnType<typeof loadPlanInputs>, overrides?: ReadonlyMap<string, number>): BudgetPlan {
  const { month, today, startDay, startDate, endDate, cashCents, laterAssignedCents, catRows, upcomingByCat,
    targetsByCat, paymentCategories, months, activity, cashSpend, cardSpend, payments } = inputs;
  const assigned = new Map(inputs.assigned);
  overrides?.forEach((cents, id) => assigned.set(id, new Map(assigned.get(id)).set(month, cents)));
  const rolled = rollEnvelopes({
    months, categoryIds: catRows.map(r => r.categoryId).filter(id => !paymentCategories.has(id)),
    paymentCategories, assigned, activity, cashSpend, cardSpend, payments,
  });
  const targetPeriod = { month, startDay, startDate, endDate };
  let targetsNeededCents = 0;
  let underfundedCents = 0;

  const groups: BudgetGroupPlan[] = [];
  const groupIndex = new Map<string, BudgetGroupPlan>();
  let totalAvailable = 0;
  const totals: BudgetPlanTotals = { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 };

  for (const row of catRows) {
    const isPayment = paymentCategories.has(row.categoryId);
    const envelope = rolled.envelopes.get(row.categoryId);
    const assignedCents = envelope?.assignedCents ?? 0;
    const activityCents = envelope?.activityCents ?? 0;
    const availableCents = envelope?.availableCents ?? 0;
    totalAvailable += availableCents;
    const spendingCents = isPayment ? 0 : -activityCents;
    const monthLeftCents = assignedCents - spendingCents;
    totals.assignedCents += assignedCents;
    totals.activityCents += activityCents;
    totals.spendingCents += spendingCents;
    totals.monthLeftCents += monthLeftCents;
    totals.availableCents += availableCents;

    const upcomingCents = upcomingByCat.get(row.categoryId) ?? 0;
    const [target = null, ...laterTargets] = targetsByCat.get(row.categoryId) ?? [];
    const progress = target === null || !hasStarted(target, month)
      ? null
      : targetProgress(target, targetPeriod, { assignedCents, activityCents, availableCents }, first => {
        // Envelopes exclude income groups. Their ordinary net is refunds minus purchases.
        let prior = 0;
        for (const [m, net] of activity.get(row.categoryId) ?? []) {
          if (m < month && (!first || m >= first)) prior -= net;
          if (!Number.isSafeInteger(prior)) throw new RangeError("Activity total exceeds the safe integer range");
        }
        return prior;
      });
    if (progress !== null) {
      targetsNeededCents += progress.neededCents;
      underfundedCents += progress.toGoCents;
    }

    let group = groupIndex.get(row.groupId);
    if (!group) {
      group = {
        groupId: row.groupId,
        groupName: row.groupName,
        categories: [],
        totals: { assignedCents: 0, activityCents: 0, spendingCents: 0, monthLeftCents: 0, availableCents: 0 },
      };
      groupIndex.set(row.groupId, group);
      groups.push(group);
    }
    group.totals.assignedCents += assignedCents;
    group.totals.activityCents += activityCents;
    group.totals.spendingCents += spendingCents;
    group.totals.monthLeftCents += monthLeftCents;
    group.totals.availableCents += availableCents;
    group.categories.push({
      categoryId: row.categoryId,
      categoryName: row.categoryName,
      assignedCents,
      activityCents,
      availableCents,
      spendingCents,
      monthLeftCents,
      upcomingCents,
      isCreditCardPayment: isPayment,
      cashOverspentCents: envelope?.cashOverspentCents ?? 0,
      creditOverspentCents: envelope?.creditOverspentCents ?? 0,
      target,
      ...(laterTargets.length > 0 && { laterTargets }),
      targetProgress: progress,
      status: categoryStatus(availableCents, {
        cashOverspentCents: envelope?.cashOverspentCents ?? 0,
        creditOverspentCents: envelope?.creditOverspentCents ?? 0,
      }, progress),
      spend: spendProgress(spendingCents, availableCents, isPayment),
    });
  }

  // This month's credit overspending is card debt, not cash the plan spent, so it is added back.
  const readyToAssign = cashCents - totalAvailable - rolled.creditOverspentCents - laterAssignedCents;

  const { elapsedDays, totalDays } = householdMonth(today, startDay, month);
  return {
    month,
    period: { startDate, endDate, elapsedDays, totalDays },
    readyToAssign,
    readyToAssignParts: { cashCents: cashCents, availableCents: totalAvailable, creditOverspentCents: rolled.creditOverspentCents, laterAssignedCents },
    groups,
    totals,
    targetsNeededCents,
    underfundedCents,
  };
}

export function assignBudget(
  db: Db,
  args: { categoryId: string; month: string; assignedCents: number },
): Budget {
  const row = { categoryId: args.categoryId, month: args.month, assignedCents: args.assignedCents };
  recordCommand(db, (tx) => {
    requireEnvelope(tx, row.categoryId);
    tx.insert(budgets).values(row)
      .onConflictDoUpdate({ target: [budgets.categoryId, budgets.month], set: { assignedCents: row.assignedCents } })
      .run();
  });
  return row;
}

// Income categories are funded by inflow into Ready to Assign, so money cannot move into or out of them.
export function requireEnvelope(tx: DbOrTx, categoryId: string): void {
  const row = tx.select({ income: categoryGroups.isIncome }).from(categories)
    .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(eq(categories.id, categoryId)).get();
  if (row && !row.income) return;
  if (!row) {
    const card = tx.select().from(accounts).where(eq(accounts.kind, "credit_card")).all()
      .find(account => canonicalCreditCardPaymentCategoryId(account.id) === categoryId);
    if (card) return saveCardEnvelope(tx, card);
  }
  throw new CategoryNotFoundError(categoryId);
}

// Must run inside recordCommand so a multi-row move is atomic.
export function adjustBudgetRow(
  tx: DbOrTx,
  categoryId: string,
  month: string,
  deltaCents: number,
): Budget {
  return tx.insert(budgets).values({ categoryId, month, assignedCents: deltaCents })
    .onConflictDoUpdate({
      target: [budgets.categoryId, budgets.month],
      set: { assignedCents: sql`${budgets.assignedCents} + ${deltaCents}` },
    })
    .returning().get();
}

/** `from` is null when the move pulled from Ready to Assign. */
export interface MoveResult {
  from: Budget | null;
  to: Budget;
}

/** A null `fromCategoryId` pulls from Ready to Assign; otherwise Ready to Assign is unchanged. */
export function moveBudget(
  db: Db,
  args: {
    month: string;
    fromCategoryId: string | null;
    toCategoryId: string;
    amountCents: number;
  },
): MoveResult {
  return recordCommand(db, (tx) => {
    let from: Budget | null = null;

    if (args.fromCategoryId !== null) {
      requireEnvelope(tx, args.fromCategoryId);
      from = adjustBudgetRow(
        tx,
        args.fromCategoryId,
        args.month,
        -args.amountCents,
      );
    }

    // Validated after the source moved so a bad destination rolls both back.
    requireEnvelope(tx, args.toCategoryId);
    const to = adjustBudgetRow(
      tx,
      args.toCategoryId,
      args.month,
      args.amountCents,
    );

    return { from, to };
  });
}
