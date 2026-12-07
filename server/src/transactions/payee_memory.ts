import { eq } from "drizzle-orm";

import { payeeCategories } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { nowMs } from "../time.ts";

/** "  Swiggy   Instamart " and "swiggy instamart" are one payee. */
export function normalizePayeeKey(name: string | null | undefined): string | null {
  const key = name?.trim().replace(/\s+/g, " ").toLowerCase();
  return key ? key : null;
}

/** The last category saved for a payee wins. Runs inside the write's command, so it commits or rolls back with the row. */
export function learnPayeeCategory(tx: DbOrTx, payeeName: string | null | undefined, categoryId: string | null | undefined): void {
  const key = normalizePayeeKey(payeeName);
  if (key === null || !categoryId) return;
  const at = nowMs();
  tx.insert(payeeCategories).values({ normalizedPayee: key, categoryId, updatedAt: at })
    .onConflictDoUpdate({ target: payeeCategories.normalizedPayee, set: { categoryId, updatedAt: at } })
    .run();
}

/** A deleted category takes its memories with it, inside the deleting command. */
export function forgetCategory(tx: DbOrTx, categoryId: string): void {
  tx.delete(payeeCategories).where(eq(payeeCategories.categoryId, categoryId)).run();
}
