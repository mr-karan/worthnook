import { and, eq, lte, sql } from "drizzle-orm";

import { accounts, transactions } from "../db/schema.ts";
import type { NewTransaction } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";

export interface ReconcileOptions {
  createAdjustment?: boolean;
  /** YYYY-MM-DD inclusive. The caller resolves "today" in the household timezone. */
  asOf: string;
}

export interface ReconcileOutcome {
  /** Before any adjustment. */
  clearedCents: number;
  diffCents: number;
  locked: boolean;
  adjustmentId: string | null;
  reconciledCount: number;
}

/** Opening balance plus cleared amounts; a missing account counts as zero opening. */
export function computeClearedBalance(
  db: DbOrTx,
  accountId: string,
  asOf: string,
): number {
  const account = db
    .select({ openingBalanceCents: accounts.openingBalanceCents })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .get();
  const opening = account?.openingBalanceCents ?? 0;
  const result = db
    .select({ total: sql<number>`coalesce(sum(${transactions.amountCents}), 0)` })
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, accountId),
        eq(transactions.cleared, true),
        lte(transactions.date, asOf),
      ),
    )
    .get();
  return opening + (result?.total ?? 0);
}

/** Assumes the account exists; the caller handles the 404. */
export function reconcileAccount(
  db: DbOrTx,
  accountId: string,
  targetBalanceCents: number,
  opts: ReconcileOptions,
): ReconcileOutcome {
  const clearedCents = computeClearedBalance(db, accountId, opts.asOf);
  const diffCents = targetBalanceCents - clearedCents;

  if (diffCents !== 0 && !opts.createAdjustment) {
    return {
      clearedCents,
      diffCents,
      locked: false,
      adjustmentId: null,
      reconciledCount: 0,
    };
  }
  const at = nowMs();
  let adjustmentId: string | null = null;
  let reconciledCount = 0;

  recordCommand(db, (tx) => {
    // Born reconciled, so the lock sweep below skips it.
    if (diffCents !== 0 && opts.createAdjustment) {
      adjustmentId = newId();
      const adjustment: NewTransaction = {
        id: adjustmentId,
        accountId,
        categoryId: null,
        payeeName: "Reconciliation adjustment",
        amountCents: diffCents,
        date: opts.asOf,
        notes: "Reconciliation adjustment",
        cleared: true,
        reconciled: true,
        origin: "reconcile",
        originRef: null,
        transferAccountId: null,
        transferGroupId: null,
        createdAt: at,
        updatedAt: at,
      };
      tx.insert(transactions).values(adjustment).run();
    }

    reconciledCount = tx
      .update(transactions)
      .set({ reconciled: true, updatedAt: at })
      .where(
        and(
          eq(transactions.accountId, accountId),
          eq(transactions.cleared, true),
          eq(transactions.reconciled, false),
          lte(transactions.date, opts.asOf),
        ),
      )
      .returning({ id: transactions.id })
      .all().length;

    tx.update(accounts)
      .set({ reconciledBalanceCents: targetBalanceCents, reconciledAt: at })
      .where(eq(accounts.id, accountId))
      .run();
  });

  return {
    clearedCents,
    diffCents,
    locked: true,
    adjustmentId,
    reconciledCount,
  };
}
