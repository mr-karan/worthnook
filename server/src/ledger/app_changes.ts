import { and, desc, eq, isNotNull, lt } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import type { TransactionScope } from "../db/integrity.ts";
import { changes } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { type DbOrTx, ledgerOperation, recordChange, recordTogether } from "../repos/command.ts";
import { describeRow, type RowChange } from "./journal.ts";
import { currencyMoves } from "./settings.ts";
import { undoChange } from "./undo.ts";

/** The IDs of the changes that are undone now. An undo that was itself undone does not count. */
function undoneChanges(db: DbOrTx) {
  const undone = new Set<number>();
  // Newest first, so whatever undid an undo comes before it.
  for (const { id, undoes } of db.select({ id: changes.id, undoes: changes.undoes }).from(changes)
    .where(isNotNull(changes.undoes)).orderBy(desc(changes.id)).all()) {
    if (!undone.has(id)) undone.add(undoes!);
  }
  return undone;
}

/** Rows only of transactions can break nothing but those transactions, so only they are checked. Undefined checks the whole ledger. */
function scopeOf(rows: RowChange[]): TransactionScope | undefined {
  if (rows.some(({ table }) => table !== "transactions" && table !== "payee_categories")) return undefined;
  const states = rows.flatMap(({ table, before, after }) => table === "transactions" ? [before, after].filter(row => row !== null) : []);
  return {
    transactionIds: [...new Set(states.map(row => String(row.id)))],
    transferGroupIds: [...new Set(states.flatMap(row => row.transferGroupId ? [String(row.transferGroupId)] : []))],
  };
}

/** How many of its changes each app has that are not undone, by app ID. */
export function changesLeft(db: DbOrTx) {
  const undone = undoneChanges(db);
  const left = new Map<string, number>();
  for (const { id, accessId } of db.select({ id: changes.id, accessId: changes.accessId }).from(changes).where(isNotNull(changes.accessId)).all()) {
    if (!undone.has(id)) left.set(accessId!, (left.get(accessId!) ?? 0) + 1);
  }
  return left;
}

/** What an app changed, newest first, and whether each is undone now. */
export function appChanges(db: DbOrTx, appId: string, { limit, before }: { limit: number; before?: number }) {
  const undone = undoneChanges(db);
  return db.select().from(changes).where(and(eq(changes.accessId, appId), before === undefined ? undefined : lt(changes.id, before)))
    .orderBy(desc(changes.id)).limit(limit).all().map(change => ({ ...change, undone: undone.has(change.id) }));
}

/** Undoes everything an app changed, newest first, each as its own change. One that can no longer be undone stays whole, and is listed. */
export function undoApp(db: Db, appId: string) {
  return recordTogether(db, tx => {
    const already = undoneChanges(tx);
    const kept: Array<{ id: number; at: number; operation: string | null; code: string; reason: string; rows: ReturnType<typeof describeRow>[] }> = [];
    let undone = 0;
    const ids = tx.select({ id: changes.id }).from(changes).where(eq(changes.accessId, appId)).orderBy(desc(changes.id)).all()
      .flatMap(({ id }) => already.has(id) ? [] : [id]);
    // Apps cannot change the currency, so this stays true while their changes are undone.
    const moves = currencyMoves(tx, ids.at(-1) ?? 0);
    for (const id of ids) {
      const change = tx.select().from(changes).where(eq(changes.id, id)).get()!;
      try {
        ledgerOperation.run({ ...ledgerOperation.getStore()!, change: { undoes: id } }, () => recordChange(tx, inner => undoChange(inner, change, moves), scopeOf(change.rows)));
        undone += 1;
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        kept.push({ id, at: change.at, operation: change.operation, code: error.code,
          // That check names rows by ID, for whoever wrote them. Here the only cause is what came after.
          reason: error.code === "projection_invalid" ? "Something added later depends on it." : error.message,
          rows: change.rows.slice(0, 5).map(describeRow) });
      }
    }
    return { undone, kept };
  });
}
