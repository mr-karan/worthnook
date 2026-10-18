import { sql, type SQL } from "drizzle-orm";

import { transactions } from "../db/schema.ts";

/** Contributions include transfers but exclude reconciliation adjustments. */
export function isNotReconciliation(): SQL {
  return sql`${transactions.origin} <> 'reconcile'`;
}

/** Economic cash flow excludes transfers and adjustments. */
export function isOrdinaryFlow(): SQL {
  return sql`${transactions.transferGroupId} IS NULL AND ${isNotReconciliation()}`;
}

/** A live row that can become one leg of a transfer. */
export function ordinaryUnlinked(): SQL {
  return sql`(${isOrdinaryFlow()}) AND ${transactions.transferAccountId} IS NULL`;
}
