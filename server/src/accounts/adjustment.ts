import { newId, type DbOrTx } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { insertTransaction } from "../transactions/authors.ts";

/** One cleared, uncategorised entry that makes an account's balance match. Inserted as it is, so it never turns into a card payment. */
export function insertAdjustment(tx: DbOrTx, accountId: string, amountCents: number, date: string) {
  const at = nowMs();
  return insertTransaction(tx, {
    id: newId(), accountId, amountCents, date, payeeName: "Balance adjustment", cleared: true, origin: "manual", createdAt: at, updatedAt: at,
  });
}
