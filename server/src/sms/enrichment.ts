import { eq } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { transactions } from "../db/schema.ts";
import { recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { writableTransaction } from "../transactions/source_identity.ts";

/**
 * Conservative enrichment of a recorded transaction an SMS matched: fills only empty fields, never
 * overwrites a user-set payee/category/amount, never changes money, stamps the stable originRef and
 * clears the row, because the bank message is evidence the money moved.
 */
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
