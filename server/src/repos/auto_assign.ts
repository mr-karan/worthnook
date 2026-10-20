import type { Db } from "../db/index.ts";
import { addMonths, monthsBetween } from "../time.ts";
import { recordCommand } from "./command.ts";
import { type BudgetCategoryPlan, type BudgetPlan, CategoryNotFoundError, adjustBudgetRow, categoryMonthFlows, computeBudgetPlan } from "./budget.ts";
import { salaryDay } from "./salary_day.ts";

export const AUTO_ASSIGN_STRATEGIES = [
  "underfunded",
  "assigned_last_month",
  "spent_last_month",
  "average_assigned",
  "average_spent",
  "reset_available",
  "reset_assigned",
] as const;
export type AutoAssignStrategy = (typeof AUTO_ASSIGN_STRATEGIES)[number];

const HISTORY_MONTHS = 12;

interface History {
  lastAssigned: Map<string, number>;
  lastSpent: Map<string, number>;
  averageAssigned: Map<string, number>;
  averageSpent: Map<string, number>;
}

/** Averages divide by months since the first assignment or on-budget transaction (max 12), so a new household is not diluted by empty months. */
function readHistory(db: Db, month: string): History {
  const lastMonth = addMonths(month, -1);
  const flows = categoryMonthFlows(db, addMonths(month, -HISTORY_MONTHS), lastMonth, salaryDay(db));

  const firstMonth = [...flows.assigned.map((r) => r.month), ...flows.activity.map((r) => r.month)].sort()[0];
  const months = firstMonth === undefined ? 0 : Math.min(HISTORY_MONTHS, monthsBetween(firstMonth, month));

  const lastAssigned = new Map<string, number>();
  const lastSpent = new Map<string, number>();
  const assignedSum = new Map<string, number>();
  const spentSum = new Map<string, number>();
  const add = (map: Map<string, number>, id: string, cents: number) => map.set(id, (map.get(id) ?? 0) + cents);
  for (const r of flows.assigned) {
    if (r.month === lastMonth) add(lastAssigned, r.categoryId, r.assignedCents);
    add(assignedSum, r.categoryId, r.assignedCents);
  }
  for (const r of flows.activity) {
    if (r.month === lastMonth) add(lastSpent, r.categoryId, -r.netCents);
    add(spentSum, r.categoryId, -r.netCents);
  }
  const average = (sums: Map<string, number>) =>
    new Map([...sums].map(([id, cents]) => [id, months === 0 ? 0 : Math.round(cents / months)]));
  return { lastAssigned, lastSpent, averageAssigned: average(assignedSum), averageSpent: average(spentSum) };
}

/** Zero deltas are left out. */
function strategyDeltas(
  strategy: AutoAssignStrategy,
  categories: BudgetCategoryPlan[],
  readyToAssign: number,
  history: History,
): Map<string, number> {
  const deltas = new Map<string, number>();
  const setAssigned = (c: BudgetCategoryPlan, cents: number) => {
    if (cents !== c.assignedCents) deltas.set(c.categoryId, cents - c.assignedCents);
  };
  let budgetLeft = readyToAssign;
  for (const c of categories) {
    switch (strategy) {
      case "underfunded": {
        const toGo = Math.min(c.targetProgress?.toGoCents ?? 0, Math.max(0, budgetLeft));
        if (toGo > 0) {
          deltas.set(c.categoryId, toGo);
          budgetLeft -= toGo;
        }
        break;
      }
      case "assigned_last_month":
        setAssigned(c, history.lastAssigned.get(c.categoryId) ?? 0);
        break;
      case "average_assigned":
        setAssigned(c, history.averageAssigned.get(c.categoryId) ?? 0);
        break;
      // A card payment envelope has no spending of its own, so spending strategies must not wipe it.
      case "spent_last_month":
        if (!c.isCreditCardPayment) setAssigned(c, Math.max(0, history.lastSpent.get(c.categoryId) ?? 0));
        break;
      case "average_spent":
        if (!c.isCreditCardPayment) setAssigned(c, Math.max(0, history.averageSpent.get(c.categoryId) ?? 0));
        break;
      case "reset_available":
        if (c.availableCents > 0) deltas.set(c.categoryId, -c.availableCents);
        break;
      case "reset_assigned":
        setAssigned(c, 0);
        break;
    }
  }
  return deltas;
}

function scopedCategories(plan: ReturnType<typeof computeBudgetPlan>, categoryIds: string[] | undefined) {
  const all = plan.groups.flatMap((g) => g.categories);
  if (categoryIds === undefined) return all;
  const known = new Set(all.map((c) => c.categoryId));
  for (const id of categoryIds) if (!known.has(id)) throw new CategoryNotFoundError(id);
  const wanted = new Set(categoryIds);
  return all.filter((c) => wanted.has(c.categoryId));
}

export interface AutoAssignPreview {
  strategy: AutoAssignStrategy;
  /** Signed change to the month's total assignment. */
  deltaCents: number;
}

export function previewAutoAssign(
  db: Db,
  args: { month: string; today: string; categoryIds?: string[] },
): AutoAssignPreview[] {
  const plan = computeBudgetPlan(db, args.month, args.today);
  const categories = scopedCategories(plan, args.categoryIds);
  const history = readHistory(db, args.month);
  return AUTO_ASSIGN_STRATEGIES.map((strategy) => {
    let deltaCents = 0;
    for (const delta of strategyDeltas(strategy, categories, plan.readyToAssign, history).values()) deltaCents += delta;
    return { strategy, deltaCents };
  });
}

const NO_HISTORY: History = { lastAssigned: new Map(), lastSpent: new Map(), averageAssigned: new Map(), averageSpent: new Map() };

/** What `underfunded` would add to the plan's month; that strategy reads no history. */
export function underfundedAssignableCents(plan: BudgetPlan): number {
  let cents = 0;
  for (const delta of strategyDeltas("underfunded", plan.groups.flatMap((g) => g.categories), plan.readyToAssign, NO_HISTORY).values()) cents += delta;
  return cents;
}

export interface AssignmentChange {
  categoryId: string;
  previousAssignedCents: number;
  assignedCents: number;
}

/** Returns each changed assignment so a client can undo with the ordinary assign command; the server keeps no command log. */
export function applyAutoAssign(
  db: Db,
  args: { month: string; today: string; strategy: AutoAssignStrategy; categoryIds?: string[] },
): AssignmentChange[] {
  return recordCommand(db, (tx) => {
    const plan = computeBudgetPlan(db, args.month, args.today);
    const categories = scopedCategories(plan, args.categoryIds);
    const deltas = strategyDeltas(args.strategy, categories, plan.readyToAssign, readHistory(db, args.month));
    const assignedById = new Map(categories.map((c) => [c.categoryId, c.assignedCents]));
    const changes: AssignmentChange[] = [];
    for (const [categoryId, delta] of deltas) {
      adjustBudgetRow(tx, categoryId, args.month, delta);
      const previousAssignedCents = assignedById.get(categoryId) ?? 0;
      changes.push({ categoryId, previousAssignedCents, assignedCents: previousAssignedCents + delta });
    }
    return changes;
  });
}
