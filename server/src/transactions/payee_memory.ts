import { and, eq, ne } from "drizzle-orm";

import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import { categories, categoryGroups, payeeCategories } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { detectCardPayment } from "./card_payments/rules.ts";

/** "  Swiggy   Instamart " and "swiggy instamart" are one payee, and so are two encodings of one Hindi word. */
export function normalizePayeeKey(name: string | null | undefined): string | null {
  const key = name?.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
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

/** The category to offer when money goes out to this payee, or the income category when it comes in. Null if the last one was the other kind. */
export function rememberedCategory(db: DbOrTx, payeeName: string, direction: "out" | "in" = "out"): string | null {
  const key = normalizePayeeKey(payeeName);
  if (key === null) return null;
  // Left uncategorised, a card payment is saved as a transfer. A category would make it spending.
  if (direction === "out" && detectCardPayment({ payeeName, notes: null, amountCents: -1, accountKind: "savings" })?.confidence === "strong") return null;
  return db.select({ id: categories.id }).from(payeeCategories)
    .innerJoin(categories, eq(categories.id, payeeCategories.categoryId))
    .innerJoin(categoryGroups, eq(categoryGroups.id, categories.groupId))
    .where(and(eq(payeeCategories.normalizedPayee, key), eq(categories.hidden, false), eq(categoryGroups.isIncome, direction === "in"),
      ne(categoryGroups.id, canonicalCreditCardPaymentsGroupId())))
    .get()?.id ?? null;
}

/** A deleted category takes its memories with it, inside the deleting command. */
export function forgetCategory(tx: DbOrTx, categoryId: string): void {
  tx.delete(payeeCategories).where(eq(payeeCategories.categoryId, categoryId)).run();
}
