import { inArray, sql } from "drizzle-orm";

import { type NewTransaction, type Transaction, transactions, users } from "../db/schema.ts";
import { type DbOrTx, ledgerOperation } from "../repos/command.ts";

/** Every entry except an import or an expense token's is added here, so its author is set in one place. */
export function insertTransaction(tx: DbOrTx, row: NewTransaction): Transaction {
  return tx.insert(transactions).values({ ...row, createdByUserId: ledgerOperation.getStore()?.person?.id ?? null }).returning().get();
}

/** Adds who logged each row, with one lookup for the whole list. Somebody removed keeps the name they last had in the change history. */
export function withAuthors<T extends Pick<Transaction, "createdByUserId">>(db: DbOrTx, rows: T[]): Array<T & { createdByName: string | null }> {
  const ids = [...new Set(rows.flatMap(row => row.createdByUserId ?? []))];
  const names = new Map<string, string | null>(ids.length
    ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)).all().map(({ id, name }) => [id, name]) : []);
  for (const id of ids) if (!names.has(id)) names.set(id, removedName(db, id));
  return rows.map(row => ({ ...row, createdByName: row.createdByUserId === null ? null : names.get(row.createdByUserId) ?? null }));
}

/** The actor of the newest change that added an entry of theirs. An undo adds rows back too, but whoever undid it did not log them. */
function removedName(db: DbOrTx, id: string): string | null {
  return db.all<{ name: string | null }>(sql`SELECT c.actor AS name FROM changes c
    WHERE c.undoes IS NULL AND instr(c.rows, ${id}) > 0 AND EXISTS (SELECT 1 FROM json_each(c.rows) r
      WHERE json_extract(r.value, '$.table') = 'transactions' AND json_extract(r.value, '$.before') IS NULL
        AND json_extract(r.value, '$.after.createdByUserId') = ${id})
    ORDER BY c.id DESC LIMIT 1`)[0]?.name ?? null;
}
