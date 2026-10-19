import { and, desc, eq, gt } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { withBalances } from "./balances.ts";
import { isTrackingKind } from "./kinds.ts";

export interface BalanceUpdate {
  /** The balance through `asOf` before the update. */
  previousCents: number;
  diffCents: number;
  /** The adjustment row, or null when the balance already matched. */
  adjustmentId: string | null;
}

/** The difference becomes one reconciliation adjustment, never cash flow, compared with the whole balance because nothing clears. */
export function updateTrackingBalance(db: Db, accountId: string, balanceCents: number, asOf: string): BalanceUpdate {
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) throw new DomainError("Not found", 404, "not_found");
  if (!isTrackingKind(account.kind)) {
    throw new DomainError("Only an asset or liability account takes a balance update. Reconcile this account instead.", 409, "not_tracking_account");
  }
  return recordCommand(db, (tx) => {
    // An adjustment dated before a later update would move that stated balance too.
    const later = tx.select({ date: transactions.date }).from(transactions)
      .where(and(eq(transactions.accountId, accountId), eq(transactions.origin, "reconcile"), gt(transactions.date, asOf)))
      .orderBy(desc(transactions.date)).limit(1).get();
    if (later) {
      throw new DomainError(`This account has a balance update on ${later.date}. Update the balance on or after that date.`, 409, "later_balance_update");
    }
    const [current] = withBalances(tx, [account], asOf);
    const previousCents = current?.balanceCents ?? account.openingBalanceCents;
    const diffCents = balanceCents - previousCents;
    if (diffCents === 0) return { previousCents, diffCents, adjustmentId: null };
    const adjustmentId = newId();
    const at = nowMs();
    tx.insert(transactions).values({
      id: adjustmentId,
      accountId,
      payeeName: "Balance update",
      amountCents: diffCents,
      date: asOf,
      notes: "Balance update",
      cleared: true,
      reconciled: true,
      origin: "reconcile",
      createdAt: at,
      updatedAt: at,
    }).run();
    tx.update(accounts)
      .set({ reconciledBalanceCents: balanceCents, reconciledAt: at })
      .where(eq(accounts.id, accountId))
      .run();
    return { previousCents, diffCents, adjustmentId };
  });
}
