import { inArray, lte, sql } from "drizzle-orm";

import type { DbOrTx } from "../repos/command.ts";
import { transactions } from "../db/schema.ts";

/**
 * Counts transfer legs. With `today`, the balances stop there, and `upcomingBalanceCents` is what the account holds once
 * its future entries have happened. Without it, every entry counts.
 */
export function withBalances<T extends { id: string; openingBalanceCents: number }>(db: DbOrTx, rows: T[], today?: string) {
  const counted = today === undefined ? sql`1` : lte(transactions.date, today);
  const activity = rows.length === 0 ? [] : db.select({
    accountId: transactions.accountId,
    entryCount: sql<number>`COUNT(*)`,
    futureCount: sql<number>`COUNT(CASE WHEN NOT ${counted} THEN 1 END)`,
    allCents: sql<number>`SUM(${transactions.amountCents})`,
    cents: sql<number>`COALESCE(SUM(CASE WHEN ${counted} THEN ${transactions.amountCents} END), 0)`,
    clearedCents: sql<number>`COALESCE(SUM(CASE WHEN ${counted} AND ${transactions.cleared} = 1 THEN ${transactions.amountCents} END), 0)`,
  }).from(transactions)
    .where(inArray(transactions.accountId, rows.map(row => row.id)))
    .groupBy(transactions.accountId)
    .all();
  const byAccount = new Map(activity.map((row) => [row.accountId, row]));
  return rows.map((row) => {
    const { entryCount, futureCount, allCents, cents, clearedCents } =
      byAccount.get(row.id) ?? { entryCount: 0, futureCount: 0, allCents: 0, cents: 0, clearedCents: 0 };
    return {
      ...row,
      balanceCents: row.openingBalanceCents + cents,
      clearedBalanceCents: row.openingBalanceCents + clearedCents,
      unclearedBalanceCents: cents - clearedCents,
      upcomingBalanceCents: row.openingBalanceCents + allCents,
      futureCount,
      entryCount,
    };
  });
}
