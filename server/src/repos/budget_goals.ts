// A goal is an envelope with a by_date target: a balance saved toward a date, not monthly spending.
import type { Db } from "../db/index.ts";
import { DomainError } from "../errors.ts";
import type { AssignmentChange } from "./auto_assign.ts";
import { type BudgetCategoryPlan, type BudgetPlan, CategoryNotFoundError, adjustBudgetRow, computeBudgetPlan } from "./budget.ts";
import { recordCommand } from "./command.ts";

/** `overdue` is a due date that passed before the balance reached the goal. */
export type GoalStatus = "reached" | "on_track" | "behind" | "overdue";

export interface Goal {
  categoryId: string;
  categoryName: string;
  groupName: string;
  goalCents: number;
  /** The envelope's Available; negative when the goal was spent from. */
  savedCents: number;
  remainingCents: number;
  dueDate: string;
  assignedCents: number;
  /** This month's share of what is left, from the target. */
  neededCents: number;
  toGoCents: number;
  status: GoalStatus;
}

export class NotAGoalError extends DomainError {
  constructor(categoryId: string) {
    super(`Category is not a goal: ${categoryId}`, 422, "not_a_goal");
  }
}

export class NotSweepableError extends DomainError {
  constructor(categoryId: string) {
    super(`Category cannot be swept: ${categoryId}`, 422, "not_sweepable");
  }
}

const isGoal = (c: BudgetCategoryPlan) => c.target?.kind === "by_date";

function goalStatus(c: BudgetCategoryPlan, goalCents: number): GoalStatus {
  if (c.availableCents >= goalCents) return "reached";
  if (c.targetProgress?.expired) return "overdue";
  return (c.targetProgress?.toGoCents ?? 0) > 0 ? "behind" : "on_track";
}

export function listGoals(plan: BudgetPlan): Goal[] {
  return plan.groups.flatMap((group) => group.categories.flatMap((c): Goal[] => {
    if (c.target?.kind !== "by_date" || c.targetProgress === null) return [];
    const goalCents = c.target.amountCents;
    return [{
      categoryId: c.categoryId,
      categoryName: c.categoryName,
      groupName: group.groupName,
      goalCents,
      savedCents: c.availableCents,
      remainingCents: Math.max(0, goalCents - c.availableCents),
      dueDate: c.targetProgress.dueDate ?? c.target.dueDate,
      assignedCents: c.assignedCents,
      neededCents: c.targetProgress.neededCents,
      toGoCents: c.targetProgress.toGoCents,
      status: goalStatus(c, goalCents),
    }];
  }));
}

export interface SweepMove {
  categoryId: string;
  categoryName: string;
  amountCents: number;
}

/** Card payment envelopes hold card debt and goals hold savings, so neither is a leftover; income is not on the plan. */
function sweepMoves(plan: BudgetPlan, toCategoryId: string, categoryIds: string[] | undefined): { destination: BudgetCategoryPlan; moves: SweepMove[] } {
  const all = plan.groups.flatMap((g) => g.categories);
  const destination = all.find((c) => c.categoryId === toCategoryId);
  if (destination === undefined) throw new CategoryNotFoundError(toCategoryId);
  if (!isGoal(destination)) throw new NotAGoalError(toCategoryId);

  const sweepable = (c: BudgetCategoryPlan) => !c.isCreditCardPayment && !isGoal(c);
  let sources = all.filter(sweepable);
  if (categoryIds !== undefined) {
    const byId = new Map(all.map((c) => [c.categoryId, c]));
    for (const id of categoryIds) {
      const c = byId.get(id);
      if (c === undefined) throw new CategoryNotFoundError(id);
      if (!sweepable(c)) throw new NotSweepableError(id);
    }
    const wanted = new Set(categoryIds);
    sources = sources.filter((c) => wanted.has(c.categoryId));
  }
  // Only a positive Available is money left over; a deficit is overspending the rollover already handles.
  const moves = sources
    .filter((c) => c.availableCents > 0)
    .map((c) => ({ categoryId: c.categoryId, categoryName: c.categoryName, amountCents: c.availableCents }));
  return { destination, moves };
}

export function previewSweep(
  db: Db,
  args: { month: string; today: string; toCategoryId: string; categoryIds?: string[] },
): SweepMove[] {
  return sweepMoves(computeBudgetPlan(db, args.month, args.today), args.toCategoryId, args.categoryIds).moves;
}

/** Moves each leftover from the month's assignment to the goal's; Ready to Assign does not change. `changes` lets a client undo with the assign command. */
export function applySweep(
  db: Db,
  args: { month: string; today: string; toCategoryId: string; categoryIds?: string[] },
): { moves: SweepMove[]; changes: AssignmentChange[] } {
  return recordCommand(db, (tx) => {
    const plan = computeBudgetPlan(db, args.month, args.today);
    const { destination, moves } = sweepMoves(plan, args.toCategoryId, args.categoryIds);
    if (moves.length === 0) return { moves, changes: [] };
    const assignedById = new Map(plan.groups.flatMap((g) => g.categories).map((c) => [c.categoryId, c.assignedCents]));
    const changes: AssignmentChange[] = [];
    let totalCents = 0;
    for (const move of moves) {
      const after = adjustBudgetRow(tx, move.categoryId, args.month, -move.amountCents);
      changes.push({ categoryId: move.categoryId, previousAssignedCents: assignedById.get(move.categoryId) ?? 0, assignedCents: after.assignedCents });
      totalCents += move.amountCents;
    }
    const after = adjustBudgetRow(tx, destination.categoryId, args.month, totalCents);
    changes.push({ categoryId: destination.categoryId, previousAssignedCents: destination.assignedCents, assignedCents: after.assignedCents });
    return { moves, changes };
  });
}
