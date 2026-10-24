import { and, eq, inArray, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import {
  type Budget,
  accounts,
  budgets,
  categories,
  categoryTargets,
  categoryGroups,
  recurrences,
  transactions,
} from "../db/schema.ts";
import {
  canonicalCreditCardPaymentCategoryId,
  canonicalCreditCardPaymentsGroupId,
} from "../canonical_ids.ts";
import { isOrdinaryFlow } from "../transactions/predicates.ts";
import { type DbOrTx, recordCommand } from "./command.ts";
import { householdMonth, monthContaining, monthKeySql, monthWindow } from "../month.ts";
import { addMonths } from "../time.ts";
import { type CardSpend, type EnvelopeMonth, type MonthMap, rollEnvelopes } from "../budget/rollover.ts";
import { spendProgress, type SpendProgress } from "../budget/spend.ts";
import { salaryDay } from "./salary_day.ts";
import { budgetReadWindow } from "./budget_window.ts";
import { DomainError } from "../errors.ts";
import {
  type CategoryStatus,
  type CategoryTarget,
  type TargetProgress,
  categoryStatus,
  targetFromRow,
  targetProgress,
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
  // Scheduled recurrence outflows still upcoming this month (>= 0).
  upcomingCents: number;
  isCreditCardPayment: boolean;
  /** The part of a negative Available caused by cash spending; it comes out of Ready to Assign next month. */
  cashOverspentCents: number;
  /** The part of a negative Available caused by card spending; it stays card debt and never reaches the payment envelope. */
  creditOverspentCents: number;
  target: CategoryTarget | null;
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

// Budgeted card spending moves into the card's payment envelope; idempotent because the id derives from the account.
function ensureCreditCardPaymentCategories(db: Db, cards: { id: string; name: string; sortOrder: number }[]): void {
  if (cards.length === 0) return;

  const groupId = canonicalCreditCardPaymentsGroupId();
  const catIds = cards.map((c) => canonicalCreditCardPaymentCategoryId(c.id));

  const groupExists =
    db
      .select({ id: categoryGroups.id })
      .from(categoryGroups)
      .where(eq(categoryGroups.id, groupId))
      .get() !== undefined;
  const existingCats = new Set(
    db
      .select({ id: categories.id })
      .from(categories)
      .where(inArray(categories.id, catIds))
      .all()
      .map((r) => r.id),
  );
  const missing = cards.filter(
    (c) => !existingCats.has(canonicalCreditCardPaymentCategoryId(c.id)),
  );
  if (groupExists && missing.length === 0) return;

  recordCommand(db, (tx) => {
    if (!groupExists) {
      const groupRow = {
        id: groupId,
        name: CCPAY_GROUP_NAME,
        isIncome: false,
        sortOrder: CCPAY_GROUP_SORT_ORDER,
      };
      tx.insert(categoryGroups).values(groupRow).onConflictDoNothing().run();
    }
    for (const card of missing) {
      const catId = canonicalCreditCardPaymentCategoryId(card.id);
      const catRow = {
        id: catId,
        name: card.name,
        groupId,
        color: null,
        icon: null,
        hidden: false,
        sortOrder: card.sortOrder,
      };
      tx.insert(categories).values(catRow).onConflictDoNothing().run();
    }
  });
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
      netCents: sql<number>`COALESCE(SUM(${transactions.planAmountCents}), 0)`,
      grossCents: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.planAmountCents} < 0 THEN -${transactions.planAmountCents} ELSE 0 END), 0)`,
    })
    .from(transactions)
    .innerJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(sql`${accounts.onBudget} = 1 AND ${isOrdinaryFlow()} AND ${transactions.categoryId} IS NOT NULL AND ${transactions.date} >= ${monthWindow(from, startDay).startDate} AND ${transactions.date} <= ${monthWindow(to, startDay).endDate}`)
    .groupBy(transactions.categoryId, cardAccountId, txMonth)
    .all();
  const assigned = db
    .select({ categoryId: budgets.categoryId, month: budgets.month, assignedCents: budgets.assignedCents })
    .from(budgets)
    .where(sql`${budgets.month} >= ${from} AND ${budgets.month} <= ${to}`)
    .all();
  return { activity, assigned };
}

type PlanAccountRow = Pick<typeof accounts.$inferSelect, "id" | "name" | "kind" | "onBudget" | "archived" | "sortOrder" | "openingBalancePlanCents">;

function planAccountRows(db: Db): PlanAccountRow[] {
  return db
    .select({
      id: accounts.id,
      name: accounts.name,
      kind: accounts.kind,
      onBudget: accounts.onBudget,
      archived: accounts.archived,
      sortOrder: accounts.sortOrder,
      openingBalancePlanCents: accounts.openingBalancePlanCents,
    })
    .from(accounts)
    .all();
}

/** Every envelope's month through `month`, read without writing. The plan and statement insights share it. */
function rollPlanEnvelopes(db: Db, month: string, accountRows: PlanAccountRow[]) {
  const cardRows = accountRows.filter((r) => r.kind === "credit_card");
  const budgetCashRows = accountRows.filter((r) => r.onBudget && r.kind !== "credit_card");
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

  // The rollover walks month by month because a negative balance resets instead of summing forward.
  const months: string[] = [];
  for (let m = budgetStartMonth; m <= month; m = addMonths(m, 1)) months.push(m);
  const isCard = sql`${accounts.kind} = 'credit_card'`;

  const addTo = (map: Map<string, MonthMap>, key: string, m: string, cents: number) => {
    let byMonth = map.get(key);
    if (!byMonth) { byMonth = new Map(); map.set(key, byMonth); }
    byMonth.set(m, (byMonth.get(m) ?? 0) + cents);
  };

  const flows = categoryMonthFlows(db, budgetStartMonth, month, startDay);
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

  // Only cash to card payments count: card to card transfers move debt, and an off-budget payer spends no budgeted cash.
  const payments = new Map<string, MonthMap>();
  if (budgetCashRows.length > 0) {
    const txMonth = monthKeySql(transactions.date, startDay);
    for (const row of db
      .select({ accountId: transactions.accountId, month: txMonth, cents: sql<number>`SUM(${transactions.planAmountCents})` })
      .from(transactions)
      .innerJoin(accounts, eq(transactions.accountId, accounts.id))
      .where(sql`${isCard} AND ${accounts.onBudget} = 1 AND ${transactions.transferGroupId} IS NOT NULL AND ${transactions.planAmountCents} > 0 AND ${transactions.date} >= ${freshStartDate} AND ${transactions.date} <= ${endDate} AND ${inArray(transactions.transferAccountId, budgetCashRows.map((r) => r.id))}`)
      .groupBy(transactions.accountId, txMonth)
      .all()) {
      addTo(payments, row.accountId, row.month, row.cents);
    }
  }

  const paymentCategories = new Map(
    cardRows.map((r) => [canonicalCreditCardPaymentCategoryId(r.id), r.id]),
  );
  const planCategoryIds = new Set(catRows.map((r) => r.categoryId));
  const rolled = rollEnvelopes({
    months,
    categoryIds: catRows.map((r) => r.categoryId).filter((id) => !paymentCategories.has(id)),
    paymentCategories: new Map([...paymentCategories].filter(([id]) => planCategoryIds.has(id))),
    assigned, activity, cashSpend, cardSpend, payments,
  });
  return { rolled, catRows, paymentCategories, budgetCashRows, isCard, startDay, startDate, endDate };
}

/** A card payment envelope's month from the plan's own rollover, or null when the card has no envelope. */
export function cardPaymentEnvelope(db: Db, cardAccountId: string, month: string): EnvelopeMonth | null {
  const { rolled } = rollPlanEnvelopes(db, month, planAccountRows(db));
  return rolled.envelopes.get(canonicalCreditCardPaymentCategoryId(cardAccountId)) ?? null;
}

// `today` decides which recurrences remain upcoming this month.
export function computeBudgetPlan(
  db: Db,
  month: string,
  today: string,
): BudgetPlan {
  const accountRows = planAccountRows(db);
  ensureCreditCardPaymentCategories(db, accountRows.filter((r) => r.kind === "credit_card" && r.onBudget && !r.archived));
  const { rolled, catRows, paymentCategories, budgetCashRows, isCard, startDay, startDate, endDate } = rollPlanEnvelopes(db, month, accountRows);

  // Card debt is not cash: the budgeted part sits in the payment envelope, the rest is debt the plan does not hold.
  const cashOpeningCents = budgetCashRows.reduce((sum, r) => sum + r.openingBalancePlanCents, 0);
  const cashActivityCents =
    db
      .select({ cents: sql<number>`COALESCE(SUM(${transactions.planAmountCents}), 0)` })
      .from(transactions)
      .innerJoin(accounts, eq(transactions.accountId, accounts.id))
      // Bounded by the plan month's end so a past month's Ready to Assign ignores later money.
      .where(sql`${accounts.onBudget} = 1 AND NOT ${isCard} AND ${transactions.date} <= ${endDate}`)
      .get()?.cents ?? 0;
  const onBudgetCash = cashOpeningCents + cashActivityCents;

  // Only the current month drops recurrences dated before today.
  const currentMonth = monthContaining(today, startDay);
  const upcomingFilter =
    month === currentMonth
      ? sql`${recurrences.nextDate} >= ${startDate} AND ${recurrences.nextDate} <= ${endDate} AND ${recurrences.nextDate} >= ${today}`
      : sql`${recurrences.nextDate} >= ${startDate} AND ${recurrences.nextDate} <= ${endDate}`;
  const upcomingByCat = new Map(
    db
      .select({
        categoryId: recurrences.categoryId,
        cents: sql<number>`COALESCE(SUM(ABS(${recurrences.amountCents})), 0)`,
      })
      .from(recurrences)
      .where(sql`${recurrences.categoryId} IS NOT NULL AND ${upcomingFilter}`)
      .groupBy(recurrences.categoryId)
      .all()
      .map((r) => [r.categoryId, r.cents]),
  );

  const targetByCat = new Map(
    db.select().from(categoryTargets).all().map((row) => [row.categoryId, targetFromRow(row)]),
  );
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
    const target = targetByCat.get(row.categoryId) ?? null;
    const progress = target === null
      ? null
      : targetProgress(target, targetPeriod, { assignedCents, activityCents, availableCents });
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
      targetProgress: progress,
      status: categoryStatus(availableCents, {
        cashOverspentCents: envelope?.cashOverspentCents ?? 0,
        creditOverspentCents: envelope?.creditOverspentCents ?? 0,
      }, progress),
      spend: spendProgress(spendingCents, availableCents, isPayment),
    });
  }

  // Money assigned to a later month already has a job; a past month's figure ignores later money, as its cash does.
  const laterAssignedCents = month < currentMonth ? 0 : db
    .select({ cents: sql<number>`COALESCE(SUM(${budgets.assignedCents}), 0)` })
    .from(budgets)
    .where(and(sql`${budgets.month} > ${month}`, inArray(budgets.categoryId, catRows.map((r) => r.categoryId))))
    .get()?.cents ?? 0;

  // This month's credit overspending is card debt, not cash the plan spent, so it is added back.
  const readyToAssign = onBudgetCash - totalAvailable - rolled.creditOverspentCents - laterAssignedCents;

  const { elapsedDays, totalDays } = householdMonth(today, startDay, month);
  return {
    month,
    period: { startDate, endDate, elapsedDays, totalDays },
    readyToAssign,
    readyToAssignParts: { cashCents: onBudgetCash, availableCents: totalAvailable, creditOverspentCents: rolled.creditOverspentCents, laterAssignedCents },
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
    tx.insert(budgets).values(row)
      .onConflictDoUpdate({ target: [budgets.categoryId, budgets.month], set: { assignedCents: row.assignedCents } })
      .run();
  });
  return row;
}

// Income categories are funded by inflow into Ready to Assign, so money cannot move into or out of them.
export function isEnvelopeCategory(tx: DbOrTx, catId: string): boolean {
  return (
    tx
      .select({ id: categories.id })
      .from(categories)
      .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
      .where(and(eq(categories.id, catId), eq(categoryGroups.isIncome, false)))
      .get() !== undefined
  );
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
      if (!isEnvelopeCategory(tx, args.fromCategoryId)) {
        throw new CategoryNotFoundError(args.fromCategoryId);
      }
      from = adjustBudgetRow(
        tx,
        args.fromCategoryId,
        args.month,
        -args.amountCents,
      );
    }

    // Validated after the source moved so a bad destination rolls both back.
    if (!isEnvelopeCategory(tx, args.toCategoryId)) {
      throw new CategoryNotFoundError(args.toCategoryId);
    }
    const to = adjustBudgetRow(
      tx,
      args.toCategoryId,
      args.month,
      args.amountCents,
    );

    return { from, to };
  });
}
