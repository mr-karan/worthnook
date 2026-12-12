import { and, inArray, lte, sql } from "drizzle-orm";

import type { DbOrTx } from "../repos/command.ts";
import { transactions } from "../db/schema.ts";

/** Counts transfer legs; omit `throughDate` for the live balance. */
export function withBalances<T extends { id: string; openingBalanceCents: number }>(
  db: DbOrTx, rows: T[], throughDate?: string,
): Array<T & { balanceCents: number; clearedBalanceCents: number; unclearedBalanceCents: number }> {
  if (rows.length === 0) return [];
  const activity = db.select({
    accountId: transactions.accountId,
    cents: sql<number>`COALESCE(SUM(${transactions.amountCents}), 0)`,
    clearedCents: sql<number>`COALESCE(SUM(CASE WHEN ${transactions.cleared} = 1 THEN ${transactions.amountCents} END), 0)`,
  }).from(transactions)
    .where(and(inArray(transactions.accountId, rows.map(row => row.id)),
      throughDate === undefined ? undefined : lte(transactions.date, throughDate)))
    .groupBy(transactions.accountId)
    .all();
  const byAccount = new Map(activity.map((row) => [row.accountId, row]));
  return rows.map((row) => {
    const flow = byAccount.get(row.id);
    const cents = flow?.cents ?? 0;
    const clearedCents = flow?.clearedCents ?? 0;
    return {
      ...row,
      balanceCents: row.openingBalanceCents + cents,
      clearedBalanceCents: row.openingBalanceCents + clearedCents,
      unclearedBalanceCents: cents - clearedCents,
    };
  });
}
