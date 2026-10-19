import { eq } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { transactions } from "../db/schema.ts";
import { recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { writableTransaction } from "../transactions/source_identity.ts";

/** Fills only empty fields and never changes money; it stamps originRef and clears the row, because the bank message is evidence. */
export function enrichMatchedTransaction(
  db: Db,
  target: typeof transactions.$inferSelect,
  input: { payee: string | null; originRef: string; body: string },
): void {
  const next = {
    ...target,
    payeeName:
      !target.payeeName && input.payee ? input.payee : target.payeeName,
    originRef: target.originRef ? target.originRef : input.originRef,
    notes:
      target.notes && target.notes.trim() !== "" ? target.notes : input.body,
    cleared: true,
    updatedAt: nowMs(),
  };
  const changed =
    next.payeeName !== target.payeeName ||
    next.originRef !== target.originRef ||
    next.notes !== target.notes ||
    !target.cleared;
  if (!changed) return;
  recordCommand(db, (tx) => {
    tx.update(transactions)
      .set(writableTransaction(next))
      .where(eq(transactions.id, target.id))
      .run();
  });
}
