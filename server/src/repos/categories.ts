import { and, eq, isNotNull, or, type SQL } from "drizzle-orm";

import { budgets, categories, categoryTargets, recurrences, transactions } from "../db/schema.ts";
import { nowMs } from "../time.ts";
import { forgetCategory } from "../transactions/payee_memory.ts";
import type { DbOrTx } from "./command.ts";

export function hasBudgetHistory(db: DbOrTx, filter: SQL): boolean {
  return !!db.select({ id: categories.id }).from(categories)
    .leftJoin(budgets, eq(budgets.categoryId, categories.id))
    .leftJoin(categoryTargets, eq(categoryTargets.categoryId, categories.id))
    .where(and(filter, or(isNotNull(budgets.categoryId), isNotNull(categoryTargets.categoryId)))).get();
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
