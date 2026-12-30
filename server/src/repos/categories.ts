import { and, eq, gt, isNotNull, max, ne, or, sql, type SQL } from "drizzle-orm";

import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import { budgets, categories, categoryGroups, categoryTargets, recurrences, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday, moneyFormat, readSettings } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { nowMs } from "../time.ts";
import { forgetCategory } from "../transactions/payee_memory.ts";
import { computeBudgetPlan } from "./budget.ts";
import type { DbOrTx } from "./command.ts";

/** An assignment of 0, as an import adds to start the plan, is no history. */
export function hasBudgetHistory(db: DbOrTx, filter: SQL): boolean {
  return !!db.select({ id: categories.id }).from(categories)
    .leftJoin(budgets, eq(budgets.categoryId, categories.id))
    .leftJoin(categoryTargets, eq(categoryTargets.categoryId, categories.id))
    .where(and(filter, or(ne(budgets.assignedCents, 0), isNotNull(categoryTargets.categoryId)))).get();
}

/** Removing a category must preserve transactions and schedules that used it. */
export function removeCategory(tx: DbOrTx, id: string) {
  const at = nowMs();
  tx.update(transactions).set({ categoryId: null, updatedAt: at }).where(eq(transactions.categoryId, id)).run();
  tx.update(recurrences).set({ categoryId: null, updatedAt: at }).where(eq(recurrences.categoryId, id)).run();
  tx.delete(budgets).where(eq(budgets.categoryId, id)).run();
  tx.delete(categoryTargets).where(eq(categoryTargets.categoryId, id)).run();
  forgetCategory(tx, id);
  tx.delete(categories).where(eq(categories.id, id)).run();
}

/** A hidden category must hold no money and expect no bill, or Ready to Assign would change for a reason nobody can see. */
export function refuseHiding(tx: DbOrTx, { id, name }: { id: string; name: string }) {
  const refuse = (message: string) => { throw new DomainError(message, 409, "category_in_use"); };
  const settings = readSettings(tx);
  const money = moneyFormat(settings);
  const today = householdToday(tx);
  const month = monthContaining(today, settings.salaryDay);
  const cents = computeBudgetPlan(tx, month, today).groups.flatMap(group => group.categories).find(row => row.categoryId === id)?.availableCents ?? 0;
  if (cents > 0) refuse(`Move ${money(cents)} out of “${name}” before hiding it.`);
  if (cents < 0) refuse(`“${name}” is overspent by ${money(-cents)}. Cover it before hiding it.`);
  if (tx.select({ id: budgets.categoryId }).from(budgets).where(and(eq(budgets.categoryId, id), gt(budgets.month, month), ne(budgets.assignedCents, 0))).get()) {
    refuse(`“${name}” has money assigned in a later month. Take it back before hiding it.`);
  }
  const bill = tx.select({ name: recurrences.name }).from(recurrences).where(and(eq(recurrences.categoryId, id), eq(recurrences.active, true))).get();
  if (bill) refuse(`“${bill.name}” in Bills uses “${name}”. Choose another category for it before hiding this one.`);
}

/** After the last one once someone has put the group in order. Until then every row has 0 and they go by when they were added. */
export function lastInGroup(tx: DbOrTx, groupId: string): number {
  const last = tx.select({ sortOrder: max(categories.sortOrder) }).from(categories).where(eq(categories.groupId, groupId)).get()?.sortOrder ?? 0;
  return last && last + 1;
}

/** Puts `id` before `beforeId`, or last without one, and numbers the rest in the order Plan shows them. */
function reorder(tx: DbOrTx, table: typeof categories | typeof categoryGroups, siblings: SQL, id: string, beforeId: string | null) {
  const rows = tx.select({ id: table.id, sortOrder: table.sortOrder }).from(table).where(siblings).orderBy(table.sortOrder, sql`${table}.rowid`).all();
  const ids = rows.map(row => row.id).filter(other => other !== id);
  const at = beforeId === null ? ids.length : ids.indexOf(beforeId);
  if (at < 0) throw new DomainError("The order changed since you opened it. Try again.", 409, "order_changed");
  ids.splice(at, 0, id);
  const old = new Map(rows.map(row => [row.id, row.sortOrder]));
  ids.forEach((sibling, sortOrder) => {
    if (old.get(sibling) !== sortOrder) tx.update(table).set({ sortOrder }).where(eq(table.id, sibling)).run();
  });
}

export const reorderCategory = (tx: DbOrTx, { id, groupId }: { id: string; groupId: string }, beforeId: string | null) =>
  reorder(tx, categories, eq(categories.groupId, groupId), id, beforeId);

/** The card payment group always comes last, so it is not one of them. */
export const reorderGroup = (tx: DbOrTx, id: string, beforeId: string | null) =>
  reorder(tx, categoryGroups, ne(categoryGroups.id, canonicalCreditCardPaymentsGroupId()), id, beforeId);
