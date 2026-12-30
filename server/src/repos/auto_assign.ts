import type { Db } from "../db/index.ts";
import { addMonths, monthsBetween } from "../time.ts";
import { recordCommand } from "./command.ts";
import { type BudgetCategoryPlan, CategoryNotFoundError, adjustBudgetRow, loadPlanInputs, projectPlan } from "./budget.ts";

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

/**
 * Averages divide by the months since the household's current run of records began (max 12). A month with no assignment
 * and no spending ends the run, so neither a new household nor an old import with a gap after it is diluted by empty months.
 */
export function planHistory({ month, assigned, activity }: Pick<ReturnType<typeof loadPlanInputs>, "month" | "assigned" | "activity">): History {
  const lastMonth = addMonths(month, -1);
  const earliest = addMonths(month, -HISTORY_MONTHS);
  const recorded = new Set<string>();
  for (const source of [assigned, activity]) {
    for (const byMonth of source.values()) for (const [m, cents] of byMonth) if (cents !== 0) recorded.add(m);
  }
  let firstMonth = lastMonth;
  // Quiet months just before this one still count as months without spending.
  while (firstMonth > earliest && !recorded.has(firstMonth)) firstMonth = addMonths(firstMonth, -1);
  while (firstMonth > earliest && recorded.has(addMonths(firstMonth, -1))) firstMonth = addMonths(firstMonth, -1);
  const read = (source: typeof assigned) => {
    const last = new Map<string, number>();
    const sums = new Map<string, number>();
    for (const [id, byMonth] of source) {
      for (const [m, cents] of byMonth) {
        if (m < firstMonth || m >= month) continue;
        if (m === lastMonth) last.set(id, cents);
        sums.set(id, (sums.get(id) ?? 0) + cents);
      }
    }
    return { last, sums };
  };
  const given = read(assigned);
  const net = read(activity);
  const months = monthsBetween(firstMonth, month);
  const spent = (map: Map<string, number>) => new Map([...map].map(([id, cents]) => [id, -cents]));
  const average = (sums: Map<string, number>) => new Map([...sums].map(([id, cents]) => [id, Math.round(cents / months)]));
  return { lastAssigned: given.last, lastSpent: spent(net.last), averageAssigned: average(given.sums), averageSpent: average(spent(net.sums)) };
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
  const past = { assigned_last_month: history.lastAssigned, spent_last_month: history.lastSpent,
    average_assigned: history.averageAssigned, average_spent: history.averageSpent }[strategy as string];
  // With nothing to copy, copying would only empty the whole plan.
  if (past && ![...past.values()].some(cents => cents !== 0)) return deltas;
  let budgetLeft = readyToAssign;
  for (const c of categories) {
    // Copying the past must not put money where nobody looks for it.
    if (past && c.hidden) continue;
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

function scopedCategories(plan: ReturnType<typeof projectPlan>, categoryIds: string[] | undefined) {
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
  /** The two parts of `deltaCents`, neither negative: what it gives to categories and what it takes from them. */
  addedCents: number;
  removedCents: number;
  changedCount: number;
}

export function previewAutoAssign(
  db: Db,
  args: { month: string; today: string; categoryIds?: string[] },
): AutoAssignPreview[] {
  const inputs = loadPlanInputs(db, args.month, args.today);
  const plan = projectPlan(inputs);
  const categories = scopedCategories(plan, args.categoryIds);
  const history = planHistory(inputs);
  return AUTO_ASSIGN_STRATEGIES.map((strategy) => {
    let addedCents = 0;
    let removedCents = 0;
    const deltas = strategyDeltas(strategy, categories, plan.readyToAssign, history);
    for (const delta of deltas.values()) {
      if (delta > 0) addedCents += delta;
      else removedCents -= delta;
    }
    return { strategy, deltaCents: addedCents - removedCents, addedCents, removedCents, changedCount: deltas.size };
  });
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
    const inputs = loadPlanInputs(db, args.month, args.today);
    const plan = projectPlan(inputs);
    const categories = scopedCategories(plan, args.categoryIds);
    const deltas = strategyDeltas(args.strategy, categories, plan.readyToAssign, planHistory(inputs));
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
