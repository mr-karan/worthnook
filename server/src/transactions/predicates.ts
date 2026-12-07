import { sql, type SQL } from "drizzle-orm";

import { transactions } from "../db/schema.ts";

/** Economic cash flow: every row but a transfer leg. */
export function isOrdinaryFlow(): SQL {
  return sql`${transactions.transferGroupId} IS NULL`;
}
