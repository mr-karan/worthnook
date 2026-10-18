import { lte, sql } from "drizzle-orm";

import type { DbOrTx } from "../repos/command.ts";
import { transactions } from "../db/schema.ts";

/**
 * THE account position: opening balance plus every row.
 *
 * Transfer legs and reconciliation adjustments count (a position is where money sits, not what
 * was earned or spent), so cash-flow summaries cannot serve as balances. `/accounts` and net position both read this so month-end history cannot drift from the
 * sidebar balance.
 *
 * `balanceCents` is in the account's currency; `balancePlanCents` is in the plan currency, the
 * only figure that may be added across accounts. `clearedBalanceCents` + `unclearedBalanceCents`
 * = `balanceCents` (Cleared + Uncleared = Working Balance). `throughDate` bounds rows by
 * civil date; omit it for the live balance, which also counts rows dated after today.
 */
export function withBalances<T extends { id: string; openingBalanceCents: number; openingBalancePlanCents: number }>(
  db: DbOrTx, rows: T[], throughDate?: string,
): Array<T & { balanceCents: number; clearedBalanceCents: number; unclearedBalanceCents: number; balancePlanCents: number }> {
  const activity = db.select({
    accountId: transactions.accountId,
    cents: sql<number>`COALESCE(SUM(${transactions.amountCents}), 0)`,
    clearedCents: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.cleared} = 1 THEN ${transactions.amountCents} END), 0)`,
    unclearedCents: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.cleared} = 0 THEN ${transactions.amountCents} END), 0)`,
    planCents: sql<number>`COALESCE(SUM(${transactions.planAmountCents}), 0)`,
  }).from(transactions)
    .where(throughDate === undefined ? undefined : lte(transactions.date, throughDate))
    .groupBy(transactions.accountId)
    .all();
  const activityByAccount = new Map(activity.map((row) => [row.accountId, row]));
  return rows.map((row) => ({
    ...row,
    balanceCents: row.openingBalanceCents + (activityByAccount.get(row.id)?.cents ?? 0),
    clearedBalanceCents: row.openingBalanceCents + (activityByAccount.get(row.id)?.clearedCents ?? 0),
    unclearedBalanceCents: activityByAccount.get(row.id)?.unclearedCents ?? 0,
    balancePlanCents: row.openingBalancePlanCents + (activityByAccount.get(row.id)?.planCents ?? 0),
  }));
}
