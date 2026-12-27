import type { TransactionUpdate } from "@/api/transactions";
import { sameTags } from "@/lib/tags";
import type { Transaction } from "@/lib/types";

/** `amountCents` is null when the amount does not parse or is zero. */
export interface RowDraft {
  date: string;
  payeeName: string;
  accountId: string;
  categoryId: string | null;
  notes: string;
  amountCents: number | null;
  /** Left out by an editor that does not show them. */
  tags?: string[];
}

type EditableField = "payeeName" | "amountCents" | "date" | "notes" | "accountId" | "categoryId";

/** A transfer leg keeps its account and never takes a category; the server refuses either change. */
export function editableFields(transaction: Transaction): Set<EditableField> {
  return new Set<EditableField>(transaction.transferGroupId
    ? ["payeeName", "amountCents", "date", "notes"]
    : ["payeeName", "amountCents", "date", "notes", "accountId", "categoryId"]);
}

/** Null when an editable amount is missing; a locked field neither dirties nor blocks the edit. */
export function rowPatch(committed: Transaction, draft: RowDraft): TransactionUpdate | null {
  const editable = editableFields(committed);
  const patch: TransactionUpdate = {};
  const nextNotes = draft.notes.trim() || null;
  if (editable.has("notes") && nextNotes !== committed.notes) patch.notes = nextNotes;
  if (editable.has("date") && draft.date !== committed.date) patch.date = draft.date;
  const nextPayeeName = draft.payeeName.trim() || null;
  if (editable.has("payeeName") && nextPayeeName !== committed.payeeName) patch.payeeName = nextPayeeName;
  if (editable.has("accountId") && draft.accountId !== committed.accountId) patch.accountId = draft.accountId;
  if (editable.has("categoryId") && draft.categoryId !== committed.categoryId) patch.categoryId = draft.categoryId;
  if (draft.tags && !sameTags(draft.tags, committed.tags)) patch.tags = draft.tags;
  if (!editable.has("amountCents")) return patch;
  if (draft.amountCents === null) return null;
  if (draft.amountCents !== committed.amountCents) patch.amountCents = draft.amountCents;
  return patch;
}

export function inversePatch(committed: Transaction, patch: TransactionUpdate): TransactionUpdate {
  const previous: TransactionUpdate = {};
  if (patch.date !== undefined) previous.date = committed.date;
  if (patch.payeeName !== undefined) previous.payeeName = committed.payeeName;
  if (patch.notes !== undefined) previous.notes = committed.notes;
  if (patch.accountId !== undefined) previous.accountId = committed.accountId;
  if (patch.categoryId !== undefined) previous.categoryId = committed.categoryId;
  if (patch.amountCents !== undefined) previous.amountCents = committed.amountCents;
  if (patch.tags !== undefined) previous.tags = committed.tags;
  return previous;
}
