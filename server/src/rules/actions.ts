// Action application. `applyActions` is pure: it returns a new object so the engine can thread a
// txn through rules without aliasing. Unknown action types pass through.

import type { TxnLike } from "./conditions.ts";

export type NotesMode = "replace" | "append" | "prepend";

export interface SetNotesValue {
  mode: NotesMode;
  text: string;
}

export interface Action {
  type: string;
  value?: unknown;
}

export interface ActionPayload {
  actions: Action[];
}

function applyNotes(existing: string | null | undefined, value: unknown): string | null {
  if (typeof value !== "object" || value === null) return existing ?? null;
  const { mode, text } = value as Partial<SetNotesValue>;
  if (typeof text !== "string") return existing ?? null;
  const cur = existing ?? "";
  switch (mode) {
    case "replace":
      return text;
    // Newline-separate only when text exists, so append/prepend onto empty notes leaves no stray newline.
    case "append":
      return cur ? `${cur}\n${text}` : text;
    case "prepend":
      return cur ? `${text}\n${cur}` : text;
    default:
      return existing ?? null;
  }
}

export function applyActions(actionPayload: ActionPayload, txn: TxnLike): TxnLike {
  const actions = Array.isArray(actionPayload?.actions) ? actionPayload.actions : [];
  let next: TxnLike = { ...txn };
  for (const action of actions) {
    if (!action || typeof action.type !== "string") continue;
    switch (action.type) {
      case "set_account":
        if (typeof action.value === "string") next = { ...next, accountId: action.value };
        break;
      case "set_payee":
        if (typeof action.value === "string") next = { ...next, payeeName: action.value };
        break;
      case "set_category":
        if (typeof action.value === "string") next = { ...next, categoryId: action.value };
        break;
      case "set_notes":
        next = { ...next, notes: applyNotes(next.notes, action.value) };
        break;
      default:
        break;
    }
  }
  return next;
}
