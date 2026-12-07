import { eq } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { categoryTargets } from "../db/schema.ts";
import { type CategoryTarget, targetToRow } from "../budget/targets.ts";
import { nowMs } from "../time.ts";
import { CategoryNotFoundError, isEnvelopeCategory } from "./budget.ts";
import { recordCommand } from "./command.ts";

export function setCategoryTarget(db: Db, categoryId: string, target: CategoryTarget): void {
  recordCommand(db, (tx) => {
    if (!isEnvelopeCategory(tx, categoryId)) throw new CategoryNotFoundError(categoryId);
    const row = { categoryId, ...targetToRow(target), updatedAt: nowMs() };
    tx.insert(categoryTargets).values(row)
      .onConflictDoUpdate({ target: categoryTargets.categoryId, set: row })
      .run();
  });
}

/** A missing target is a no-op, so a retried delete succeeds. */
export function clearCategoryTarget(db: Db, categoryId: string): void {
  recordCommand(db, (tx) => {
    if (!isEnvelopeCategory(tx, categoryId)) throw new CategoryNotFoundError(categoryId);
    tx.delete(categoryTargets).where(eq(categoryTargets.categoryId, categoryId)).run();
  });
}
