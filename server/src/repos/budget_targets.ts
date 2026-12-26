import { and, eq } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { categoryTargets } from "../db/schema.ts";
import { type CategoryTarget, targetToRow } from "../budget/targets.ts";
import { DomainError } from "../errors.ts";
import { salaryDay } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { addMonths, nowMs } from "../time.ts";
import { requireEnvelope } from "./budget.ts";
import { type DbOrTx, recordCommand } from "./command.ts";

type Months = Pick<CategoryTarget, "startMonth" | "endMonth">;

/** Empties these months of targets. One that reaches outside them keeps its other months. */
function clearMonths(tx: DbOrTx, categoryId: string, { startMonth: start = "", endMonth: end }: Months) {
  if (end !== undefined && end < start) throw new DomainError("The target must end on or after its first month.", 400, "invalid_end_month");
  for (const row of tx.select().from(categoryTargets).where(eq(categoryTargets.categoryId, categoryId)).all()) {
    if ((row.endMonth !== null && row.endMonth < start) || (end !== undefined && row.startMonth > end)) continue;
    tx.delete(categoryTargets).where(and(eq(categoryTargets.categoryId, categoryId), eq(categoryTargets.startMonth, row.startMonth))).run();
    if (row.startMonth < start) tx.insert(categoryTargets).values({ ...row, endMonth: addMonths(start, -1) }).run();
    if (end !== undefined && (row.endMonth === null || row.endMonth > end)) tx.insert(categoryTargets).values({ ...row, startMonth: addMonths(end, 1) }).run();
  }
}

export function setCategoryTarget(db: Db, categoryId: string, target: CategoryTarget): void {
  recordCommand(db, (tx) => {
    requireEnvelope(tx, categoryId);
    if (target.startMonth && target.kind === "by_date" && target.repeatMonths === null
      && target.startMonth > monthContaining(target.dueDate, salaryDay(db))) {
      throw new DomainError("The target must start before its due date.", 400, "invalid_start_month");
    }
    clearMonths(tx, categoryId, target);
    tx.insert(categoryTargets).values({ categoryId, ...targetToRow(target), updatedAt: nowMs() }).run();
  });
}

/** All targets are saved or none are. */
export function setCategoryTargets(db: Db, targets: readonly { categoryId: string; target: CategoryTarget }[]): void {
  recordCommand(db, () => {
    for (const { categoryId, target } of targets) setCategoryTarget(db, categoryId, target);
  });
}

/** A missing target is a no-op, so a retried delete succeeds. */
export function clearCategoryTarget(db: Db, categoryId: string, months: Months = {}): void {
  recordCommand(db, (tx) => {
    requireEnvelope(tx, categoryId);
    clearMonths(tx, categoryId, months);
  });
}
