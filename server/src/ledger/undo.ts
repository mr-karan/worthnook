import { desc, isNotNull } from "drizzle-orm";
import { changes } from "../db/schema.ts";
import { isImport } from "../imports/kinds.ts";
import { type DbOrTx, ledgerOperation } from "../repos/command.ts";
import { refuseUndoReconciled } from "../transactions/reconciled.ts";
import { respell } from "../transactions/tags.ts";
import { restoreRows } from "./journal.ts";
import { refuseOldCurrency } from "./settings.ts";

/** The IDs of the changes that are undone now. An undo that was itself undone does not count. */
export function undoneChanges(db: DbOrTx) {
  const undone = new Set<number>();
  // Newest first, so whatever undid an undo comes before it.
  for (const { id, undoes } of db.select({ id: changes.id, undoes: changes.undoes }).from(changes)
    .where(isNotNull(changes.undoes)).orderBy(desc(changes.id)).all()) {
    if (!undone.has(id)) undone.add(undoes!);
  }
  return undone;
}

/** Puts back everything one change did, inside the caller's command. Refuses if later changes touched the same data. Pass `moves` to undo many. */
export function undoChange(tx: DbOrTx, change: Pick<typeof changes.$inferSelect, "id" | "operation" | "rows">, moves?: Parameters<typeof refuseOldCurrency>[2]) {
  refuseOldCurrency(tx, change, moves);
  refuseUndoReconciled(tx, change.rows);
  // Undoing an import removes what it added, so what was deleted by hand since is no obstacle.
  restoreRows(tx, change.rows, { id: change.id, actor: ledgerOperation.getStore()?.actor() }, isImport(change.operation));
  const tagged = change.rows.flatMap(({ table, before }) => table === "transactions" && before?.tags && before.tags !== "[]" ? [String(before.id)] : []);
  if (tagged.length) respell(tx, tagged);
}
