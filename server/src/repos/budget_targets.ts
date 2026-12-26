import { eq } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { categoryTargets } from "../db/schema.ts";
import { type CategoryTarget, targetToRow } from "../budget/targets.ts";
import { DomainError } from "../errors.ts";
import { salaryDay } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { nowMs } from "../time.ts";
import { requireEnvelope } from "./budget.ts";
import { recordCommand } from "./command.ts";

export function setCategoryTarget(db: Db, categoryId: string, target: CategoryTarget): void {
  recordCommand(db, (tx) => {
    requireEnvelope(tx, categoryId);
    if (target.startMonth && target.kind === "by_date" && target.repeatMonths === null
      && target.startMonth > monthContaining(target.dueDate, salaryDay(db))) {
      throw new DomainError("The target must start before its due date.", 400, "invalid_start_month");
    }
    const row = { categoryId, ...targetToRow(target), updatedAt: nowMs() };
    tx.insert(categoryTargets).values(row)
      .onConflictDoUpdate({ target: categoryTargets.categoryId, set: row })
      .run();
  });
}

/** All targets are saved or none are. */
export function setCategoryTargets(db: Db, targets: readonly { categoryId: string; target: CategoryTarget }[]): void {
  recordCommand(db, () => {
    for (const { categoryId, target } of targets) setCategoryTarget(db, categoryId, target);
  });
}

/** A missing target is a no-op, so a retried delete succeeds. */
export function clearCategoryTarget(db: Db, categoryId: string): void {
  recordCommand(db, (tx) => {
    requireEnvelope(tx, categoryId);
    tx.delete(categoryTargets).where(eq(categoryTargets.categoryId, categoryId)).run();
  });
}
