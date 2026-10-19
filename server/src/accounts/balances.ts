import { lte, sql } from "drizzle-orm";

import type { DbOrTx } from "../repos/command.ts";
import { transactions } from "../db/schema.ts";

/** Counts transfer legs and adjustments; only `balancePlanCents` may be added across accounts; omit `throughDate` for the live balance. */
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
