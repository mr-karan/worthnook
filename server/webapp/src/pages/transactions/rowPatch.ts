import type { TransactionUpdate } from "@/api/transactions";
import type { Transaction } from "@/lib/types";

/** `amountCents` is null when the amount does not parse or is zero. */
export interface RowDraft {
  date: string;
  payeeName: string;
  accountId: string;
  categoryId: string | null;
  notes: string;
  amountCents: number | null;
}

/** Null when an editable amount is missing. Only `editableFields` are compared,
 *  so a locked field neither dirties nor blocks the edit. */
export function rowPatch(committed: Transaction, draft: RowDraft): TransactionUpdate | null {
  const editable = new Set(committed.editableFields);
  const patch: TransactionUpdate = {};
  const nextNotes = draft.notes.trim() || null;
  if (editable.has("notes") && nextNotes !== committed.notes) patch.notes = nextNotes;
  if (editable.has("date") && draft.date !== committed.date) patch.date = draft.date;
  const nextPayeeName = draft.payeeName.trim() || null;
  if (editable.has("payeeName") && nextPayeeName !== committed.payeeName) patch.payeeName = nextPayeeName;
  if (editable.has("accountId") && draft.accountId !== committed.accountId) patch.accountId = draft.accountId;
  if (editable.has("categoryId") && draft.categoryId !== committed.categoryId) patch.categoryId = draft.categoryId;
  if (!editable.has("amountCents")) return patch;
  if (draft.amountCents === null) return null;
  if (draft.amountCents !== committed.amountCents) patch.amountCents = draft.amountCents;
  return patch;
}

/** Undo: restores every field `patch` changes to its stored value. */
export function inversePatch(committed: Transaction, patch: TransactionUpdate): TransactionUpdate {
  const previous: TransactionUpdate = {};
  if (patch.date !== undefined) previous.date = committed.date;
  if (patch.payeeName !== undefined) previous.payeeName = committed.payeeName;
  if (patch.notes !== undefined) previous.notes = committed.notes;
  if (patch.accountId !== undefined) previous.accountId = committed.accountId;
  if (patch.categoryId !== undefined) previous.categoryId = committed.categoryId;
  if (patch.amountCents !== undefined) previous.amountCents = committed.amountCents;
  return previous;
}
