import { eq } from "drizzle-orm";

import { type Transaction, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import type { RowChange } from "../ledger/journal.ts";
import type { DbOrTx } from "../repos/command.ts";

const COUNTED = ["accountId", "amountCents", "date", "cleared"] as const;

type Counted = { [K in typeof COUNTED[number]]?: unknown };
const recounted = (before: Counted, after: Counted) => COUNTED.some(field => after[field] !== undefined && after[field] !== before[field]);

/**
 * Refuses to delete a reconciled entry, or to change what its reconciled balance counted, unless the caller confirms.
 * `next` is null for a delete. Payee, category, notes and tags stay free to change.
 */
export function refuseReconciled(existing: Transaction, next: Partial<Transaction> | null, confirmed: boolean | undefined): void {
  if (confirmed || existing.reconciledAt === null) return;
  if (next && !recounted(existing, next)) return;
  throw new DomainError("This entry is part of a balance you already reconciled. Changing it will make that balance wrong. Confirm to change it anyway.",
    409, "entry_reconciled", { id: existing.id, reconciledAt: existing.reconciledAt });
}

/** The mark an entry keeps through a change. One whose counted figures moved is no longer in that balance, until the next check counts it. */
export function keptMark(existing: Transaction, next: Partial<Transaction>): number | null {
  return recounted(existing, next) ? null : existing.reconciledAt;
}

/** An old change must not be undone under a balance reconciled since. The rows say what the change did, in the journal's own format. */
export function refuseUndoReconciled(tx: DbOrTx, rows: RowChange[]): void {
  for (const { table, before, after } of rows) {
    // A row the change itself marked is compared with its mark when it is put back.
    if (table !== "transactions" || !after || (after.reconciledAt ?? null) !== null) continue;
    if (before ? !recounted(before, after) : "reconciledAt" in after) continue;
    const now = tx.select({ reconciledAt: transactions.reconciledAt }).from(transactions).where(eq(transactions.id, String(after.id))).get();
    if (now?.reconciledAt) {
      throw new DomainError("This entry has since been part of a balance check. Undoing this would make that balance wrong. Undo the check first, or change the entry in Activity.",
        409, "entry_reconciled", { id: String(after.id), reconciledAt: now.reconciledAt });
    }
  }
}
