import { and, eq, inArray } from "drizzle-orm";

import { transactions, type Transaction } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { ANNOTATION_FIELDS } from "./annotations.ts";

/** Every field `PATCH /transactions/{id}` accepts. The route schema is typed against this list. */
export const PATCH_FIELDS = [
  "accountId",
  "categoryId",
  "payeeName",
  "amountCents",
  "date",
  "occurredAt",
  "notes",
  "cleared",
  "origin",
  "originRef",
  "transferAccountId",
  "transferGroupId",
  "bookingReference",
  "documentReference",
  "rewardPointsUsed",
  "originalAmountCents",
  "originalCurrency",
] as const;
export type PatchField = (typeof PATCH_FIELDS)[number];

/** A transfer leg's account and linkage. An edit keeps the stored values. */
export const TRANSFER_LINK_FIELDS: readonly PatchField[] = ["accountId", "transferAccountId", "transferGroupId"];

/** The fields `patchTransaction` changes without `force`; editable.test.ts probes every field through PATCH. */
function editableFields(
  row: Pick<Transaction, "reconciled" | "transferGroupId">,
  siblingReconciled: boolean,
): PatchField[] {
  if (siblingReconciled) return [];
  return PATCH_FIELDS.filter((field) => {
    if (row.reconciled && !ANNOTATION_FIELDS.has(field)) return false;
    if (row.transferGroupId && (field === "categoryId" || TRANSFER_LINK_FIELDS.includes(field))) return false;
    return true;
  });
}

export function attachEditableFields<T extends Transaction>(
  db: DbOrTx,
  rows: T[],
): (T & { editableFields: PatchField[] })[] {
  const groups = [...new Set(rows.flatMap((row) => row.transferGroupId ? [row.transferGroupId] : []))];
  const reconciledLegs = groups.length === 0 ? [] : db
    .select({ id: transactions.id, transferGroupId: transactions.transferGroupId })
    .from(transactions)
    .where(and(inArray(transactions.transferGroupId, groups), eq(transactions.reconciled, true)))
    .all();
  return rows.map((row) => ({
    ...row,
    editableFields: editableFields(row, reconciledLegs.some((leg) => leg.transferGroupId === row.transferGroupId && leg.id !== row.id)),
  }));
}
