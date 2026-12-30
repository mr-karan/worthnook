import { eq, gte, isNull, or, sql } from "drizzle-orm";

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
import { type DbOrTx, recordCommand } from "./command.ts";
import { householdMonth, monthContaining, monthWindow } from "../month.ts";
import { addMonths, monthsBetween } from "../time.ts";
import { type CardSpend, type MonthMap, rollEnvelopes } from "../budget/rollover.ts";
import { spendProgress, type SpendProgress } from "../budget/spend.ts";
import { salaryDay } from "../ledger/settings.ts";
import { DomainError } from "../errors.ts";
import {
  type CategoryStatus,
  type CategoryTarget,
  type TargetProgress,
  categoryStatus,
  targetFromRow,
  payoffProgress,
  targetProgress,
  hasStarted,
} from "../budget/targets.ts";

/** A category that is missing or in an income group is not an envelope. */
export class CategoryNotFoundError extends DomainError {
  constructor(categoryId: string) {
    super("This category was deleted or is not in the plan.", 404, "category_not_found", { id: categoryId });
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
  // Unpaid bill occurrences this month (>= 0), overdue ones included, as the Bills summary counts them.
  upcomingCents: number;
  isCreditCardPayment: boolean;
  hidden?: true;
  /** Hidden, and with nothing here that needs a look, so lists leave it out. Money or a bill in it brings it back. */
  tucked?: true;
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

export const CCPAY_GROUP_NAME = "Credit card payments";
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

function addTo(map: Map<string, MonthMap>, key: string, month: string, cents: number) {
  let byMonth = map.get(key);
  if (!byMonth) map.set(key, byMonth = new Map());
  byMonth.set(month, (byMonth.get(month) ?? 0) + cents);
}

/** Adds up every row through `endDate` in one unsorted scan. GROUP BY would sort them first, for groups of about one row. */
function monthlyFlows(db: DbOrTx, endDate: string, startDay: number, cards: ReadonlySet<string>) {
  const activity = new Map<string, MonthMap>();
  const cashSpend = new Map<string, MonthMap>();
  const cardSpend = new Map<string, Map<string, Map<string, CardSpend>>>();
  const payments = new Map<string, MonthMap>();
  const cardActivity = new Map<string, number>();
  let cashActivityCents = 0;
  const monthOf = new Map<string, string>();
  const rows = db.select({
    accountId: transactions.accountId, categoryId: transactions.categoryId, date: transactions.date, cents: transactions.amountCents,
    transferGroupId: transactions.transferGroupId, transferAccountId: transactions.transferAccountId,
    id: transactions.id, occurredAt: transactions.occurredAt,
  }).from(transactions)
    // "+" keeps SQLite off the date index, which would look up every row out of order.
    .where(sql`+${transactions.date} <= ${endDate}`).values() as [string, string | null, string, number, string | null, string | null, string, number | null][];
  for (const [accountId, categoryId, date, cents, transferGroupId, transferAccountId, id, occurredAt] of rows) {
    const isCard = cards.has(accountId);
    if (isCard) cardActivity.set(accountId, (cardActivity.get(accountId) ?? 0) + cents);
    else cashActivityCents += cents;
    let month = monthOf.get(date);
    if (month === undefined) monthOf.set(date, month = monthContaining(date, startDay));
    if (transferGroupId !== null) {
      // Only cash to card payments count: card to card transfers move debt.
      if (isCard && cents > 0 && !cards.has(transferAccountId!)) {
        addTo(payments, accountId, month, cents);
      }
    } else if (categoryId !== null) {
      addTo(activity, categoryId, month, cents);
      if (!isCard) {
        if (cents < 0) addTo(cashSpend, categoryId, month, -cents);
        continue;
      }
      let byMonth = cardSpend.get(categoryId);
      if (!byMonth) cardSpend.set(categoryId, byMonth = new Map());
      let byCard = byMonth.get(month);
      if (!byCard) byMonth.set(month, byCard = new Map());
      let spend = byCard.get(accountId);
      if (!spend) byCard.set(accountId, spend = { grossCents: 0, netCents: 0, charges: [] });
      if (cents < 0) {
        spend.grossCents -= cents;
        spend.charges.push({ id, date, occurredAt, cents: -cents });
      }
      spend.netCents -= cents;
    }
  }
  return { activity, cashSpend, cardSpend, payments, cardActivity, cashActivityCents };
}

type PlanAccountRow = Pick<typeof accounts.$inferSelect, "id" | "name" | "kind" | "archived" | "sortOrder" | "openingBalanceCents">;

function planAccountRows(db: DbOrTx): PlanAccountRow[] {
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

export function loadPlanInputs(db: DbOrTx, month: string, today: string, openBills?: Occurrence[]) {
  const accountRows = planAccountRows(db);
  const cardRows = accountRows.filter((r) => r.kind === "credit_card");
  const budgetCashRows = accountRows.filter((r) => r.kind !== "credit_card");
  const startDay = salaryDay(db);
  const { startDate, endDate } = monthWindow(month, startDay);

  // Income groups are not envelopes; their inflow lands in Ready to Assign.
  const catRows = db
    .select({
      categoryId: categories.id,
      categoryName: categories.name,
      groupId: categoryGroups.id,
      groupName: categoryGroups.name,
      groupSort: categoryGroups.sortOrder,
      catSort: categories.sortOrder,
      hidden: categories.hidden,
    })
    .from(categories)
    .innerJoin(categoryGroups, eq(categories.groupId, categoryGroups.id))
    .where(eq(categoryGroups.isIncome, false))
    .orderBy(categoryGroups.sortOrder, sql`${categoryGroups}.rowid`, categories.sortOrder, sql`${categories}.rowid`)
    .all();

  // Older ledgers may have a card without a persisted envelope. A read must not create one.
  const categoryById = new Map(catRows.map(row => [row.categoryId, row]));
  const paymentCategories = new Map<string, string>();
  const archivedCards = new Set<string>();
  for (const card of cardRows) {
    const categoryId = canonicalCreditCardPaymentCategoryId(card.id);
    const row = categoryById.get(categoryId);
    if (!row && card.archived) continue;
    paymentCategories.set(categoryId, card.id);
    if (card.archived) archivedCards.add(categoryId);
    if (row) row.categoryName = card.name;
    else catRows.push({ categoryId, categoryName: card.name, groupId: canonicalCreditCardPaymentsGroupId(),
      groupName: CCPAY_GROUP_NAME, groupSort: CCPAY_GROUP_SORT_ORDER, catSort: card.sortOrder, hidden: false });
  }

  const envelopes = new Set(catRows.map(r => r.categoryId));
  const currentMonth = monthContaining(today, startDay);
  const assigned = new Map<string, MonthMap>();
  let budgetStartMonth = month;
  // Money assigned to a later month already has a job; a past month's figure ignores later money, as its cash does.
  let laterAssignedCents = 0;
  for (const row of db.select().from(budgets).all()) {
    if (row.month > month) {
      if (month >= currentMonth && envelopes.has(row.categoryId)) laterAssignedCents += row.assignedCents;
      continue;
    }
    if (row.month < budgetStartMonth) budgetStartMonth = row.month;
    addTo(assigned, row.categoryId, row.month, row.assignedCents);
  }
  // The rollover walks month by month because a negative balance resets instead of summing forward.
  const months = Array.from({ length: monthsBetween(budgetStartMonth, month) + 1 }, (_, i) => addMonths(budgetStartMonth, i));
  const { cashActivityCents, cardActivity, ...flows } = monthlyFlows(db, endDate, startDay, new Set(cardRows.map(r => r.id)));

  // Each category's targets from this month on, earliest first.
  const targetsByCat = new Map<string, CategoryTarget[]>();
  for (const row of db.select().from(categoryTargets)
    .where(or(isNull(categoryTargets.endMonth), gte(categoryTargets.endMonth, month))).orderBy(categoryTargets.startMonth).all()) {
    targetsByCat.set(row.categoryId, [...targetsByCat.get(row.categoryId) ?? [], targetFromRow(row)]);
  }
  const owed = new Map(cardRows.map(card => [card.id, Math.max(0, -card.openingBalanceCents - (cardActivity.get(card.id) ?? 0))]));
  // Card debt is not cash: the budgeted part sits in the payment envelope, the rest is debt the plan does not hold.
  const cashOpeningCents = budgetCashRows.reduce((sum, r) => sum + r.openingBalanceCents, 0);
  const cashCents = cashOpeningCents + cashActivityCents;

  // The current month still owes every overdue occurrence.
  const upcomingFrom = month === currentMonth ? "" : startDate;
  const upcomingByCat = new Map<string, number>();
  for (const { bill, dueDate } of openBills ?? billLedger(db, endDate, today).open) {
    if (dueDate < upcomingFrom || dueDate > endDate || bill.categoryId === null) continue;
    upcomingByCat.set(bill.categoryId, (upcomingByCat.get(bill.categoryId) ?? 0) - bill.amountCents);
  }

  return { month, currentMonth, today, startDay, startDate, endDate, cashCents, laterAssignedCents, catRows, upcomingByCat, owed,
    targetsByCat, paymentCategories, archivedCards, months, assigned, ...flows } as const;
}

/** What is owed on the card a payment envelope pays, with every entry through the end of the month. Undefined for other categories.
 * The plan itself leaves it out: an app that may read the plan may not read account balances. */
export function owedOnCard({ owed, paymentCategories }: ReturnType<typeof loadPlanInputs>, categoryId: string): number | undefined {
  const card = paymentCategories.get(categoryId);
  return card === undefined ? undefined : owed.get(card);
}

export function computeBudgetPlan(db: DbOrTx, month: string, today: string, openBills?: Occurrence[], overrides?: ReadonlyMap<string, number>) {
  return projectPlan(loadPlanInputs(db, month, today, openBills), overrides);
}

export function projectPlan(inputs: ReturnType<typeof loadPlanInputs>, overrides?: ReadonlyMap<string, number>): BudgetPlan {
  const { month, currentMonth, today, startDay, startDate, endDate, cashCents, laterAssignedCents, catRows, upcomingByCat, owed,
    targetsByCat, paymentCategories, archivedCards, months, activity, cashSpend, cardSpend, payments } = inputs;
  const assigned = new Map(inputs.assigned);
  overrides?.forEach((cents, id) => assigned.set(id, new Map(assigned.get(id)).set(month, cents)));
  const categoryIds = catRows.map(r => r.categoryId).filter(id => !paymentCategories.has(id));
  const roll = (given: typeof assigned) => rollEnvelopes({ months, categoryIds, paymentCategories, assigned: given, activity, cashSpend, cardSpend, payments });
  const rolled = roll(assigned);
  const targetPeriod = { month, startDay, startDate, endDate };
  // Nobody can see what a hidden category still asks for, so it asks for nothing from now on.
  const targetsOf = (row: (typeof catRows)[number]) => row.hidden && month >= currentMonth ? [] : targetsByCat.get(row.categoryId) ?? [];
  const progressOf = new Map<string, TargetProgress>();
  for (const row of catRows) {
    const [target] = targetsOf(row);
    const envelope = rolled.envelopes.get(row.categoryId);
    if (!target || !envelope || paymentCategories.has(row.categoryId) || !hasStarted(target, month)) continue;
    const progress = targetProgress(target, targetPeriod, envelope, first => {
      // Envelopes exclude income groups. Their ordinary net is refunds minus purchases.
      let prior = 0;
      for (const [m, net] of activity.get(row.categoryId) ?? []) {
        if (m < month && (!first || m >= first)) prior -= net;
        if (!Number.isSafeInteger(prior)) throw new RangeError("Activity total exceeds the safe integer range");
      }
      return prior;
    });
    progressOf.set(row.categoryId, progress);
  }
  const payoffs = catRows.flatMap(row => {
    const card = paymentCategories.get(row.categoryId), [target] = targetsOf(row);
    return card !== undefined && target && hasStarted(target, month) ? [{ id: row.categoryId, card, target }] : [];
  });
  if (payoffs.length > 0) {
    // Meeting a category's target covers its card overspending, which moves money to the card. The payoff must not ask for that money again.
    const met: typeof assigned = new Map();
    for (const [id, { toGoCents }] of progressOf) {
      const envelope = rolled.envelopes.get(id)!;
      if (toGoCents > 0 && envelope.creditOverspentCents > 0) met.set(id, new Map(assigned.get(id)).set(month, envelope.assignedCents + toGoCents));
    }
    const covered = met.size ? roll(new Map([...assigned, ...met])) : rolled;
    for (const { id, card, target } of payoffs) {
      const envelope = rolled.envelopes.get(id)!;
      const held = covered.envelopes.get(id)!.availableCents - envelope.assignedCents;
      progressOf.set(id, payoffProgress(target, targetPeriod, envelope, Math.max(0, owed.get(card)! - held)));
    }
  }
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
    const [target = null, ...laterTargets] = targetsOf(row);
    // An archived card leaves the plan in every month its envelope neither holds nor moves money.
    if (archivedCards.has(row.categoryId) && !(target && owed.get(paymentCategories.get(row.categoryId)!)) && !assignedCents && !activityCents && !availableCents && !upcomingCents) continue;
    const progress = progressOf.get(row.categoryId) ?? null;
    const idle = availableCents === 0 && (month < currentMonth ? assignedCents === 0 && activityCents === 0 : upcomingCents === 0);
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
      ...(row.hidden && { hidden: true, ...(idle && { tucked: true }) }),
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
