import { desc, sql } from "drizzle-orm";

import { changes } from "../db/schema.ts";
import { type DbOrTx, ledgerOperation } from "../repos/command.ts";

/** Who last changed a row: "You", a name, or null when that is not known. `key` holds the fields that identify the row. */
export function lastChangedBy(tx: DbOrTx, table: string, key: Record<string, string>): string | null {
  const actor = tx.select({ actor: changes.actor }).from(changes).where(sql`EXISTS (SELECT 1 FROM json_each(${changes.rows})
    WHERE value ->> '$.table' = ${table} AND ${sql.join(Object.entries(key).map(([field, value]) =>
      sql`coalesce(value ->> ${`$.after.${field}`}, value ->> ${`$.before.${field}`}) = ${value}`), sql` AND `)})`)
    .orderBy(desc(changes.id)).limit(1).get()?.actor ?? null;
  return actor && actor === ledgerOperation.getStore()?.actor() ? "You" : actor;
}
