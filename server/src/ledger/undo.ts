import { changes } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { respell } from "../transactions/tags.ts";
import { restoreRows } from "./journal.ts";
import { refuseOldCurrency } from "./settings.ts";

/** Puts back everything one change did, inside the caller's command. Refuses if later changes touched the same data. Pass `moves` to undo many. */
export function undoChange(tx: DbOrTx, change: Pick<typeof changes.$inferSelect, "id" | "rows">, moves?: Parameters<typeof refuseOldCurrency>[2]) {
  refuseOldCurrency(tx, change, moves);
  restoreRows(tx, change.rows);
  const tagged = change.rows.flatMap(({ table, before }) => table === "transactions" && before?.tags && before.tags !== "[]" ? [String(before.id)] : []);
  if (tagged.length) respell(tx, tagged);
}
