import { and, desc, isNotNull, sql } from "drizzle-orm";

import type { DbOrTx } from "../repos/command.ts";
import { transactions } from "../db/schema.ts";

export interface PayeeName {
  name: string;
  useCount: number;
}

/** There is no payee entity; a name is a payee. */
export function payeeNames(db: DbOrTx, opts: { query?: string; limit?: number } = {}): PayeeName[] {
  const useCount = sql<number>`count(*)`;
  const named = sql`${isNotNull(transactions.payeeName)} AND trim(${transactions.payeeName}) <> ''`;
  const query = db.select({ name: transactions.payeeName, useCount })
    .from(transactions)
    .where(opts.query ? and(named, sql`instr(lower(${transactions.payeeName}), ${opts.query.toLocaleLowerCase("en-US")}) > 0`) : named)
    .groupBy(transactions.payeeName)
    .orderBy(desc(useCount), transactions.payeeName);
  const rows = opts.limit === undefined ? query.all() : query.limit(opts.limit).all();
  return rows.flatMap((row) => row.name === null ? [] : [{ name: row.name, useCount: row.useCount }]);
}
