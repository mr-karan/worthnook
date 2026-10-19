// Row provenance, derived only from fields the transactions endpoint returns.
// Nothing is inferred from a score.

import type { Transaction, TransactionOrigin } from "@/lib/types";

export type SourceKind = TransactionOrigin;

export interface SourceBadge {
  kind: SourceKind;
  /** Register-density label: one short word. */
  label: string;
  /** The longer sentence, used as the badge title and in the detail dialog. */
  description: string;
}

const SOURCE_BADGES: Record<SourceKind, Omit<SourceBadge, "kind">> = {
  statement: { label: "Statement", description: "From an uploaded bank or card statement." },
  sms: {
    label: "Bank message",
    description: "Read from a bank message. The household server keeps the message.",
  },
  mcp: { label: "Assistant", description: "Created by an agent tool." },
  reconcile: { label: "Reconcile", description: "A reconciliation adjustment. It corrects the account balance to match the bank. It is not a payment." },
  transfer: { label: "Transfer", description: "Created as one leg of a transfer between accounts." },
  recurrence: { label: "Recurring", description: "Created by a recurring schedule." },
  manual: { label: "Manual", description: "Entered by hand." },
};

/** A row the server sent without an origin is a person's entry. */
function sourceKind(origin: TransactionOrigin | undefined): SourceKind {
  return origin ?? "manual";
}

export function transactionSource(
  transaction: Pick<Transaction, "origin">,
): SourceBadge {
  const kind = sourceKind(transaction.origin);
  return { kind, ...SOURCE_BADGES[kind] };
}

/** `cleared` means the money moved; `reconciled` means matched to a bank
 *  balance and frozen. Never read them as the same. */
export type BookkeepingState = "reconciled" | "cleared" | "uncleared";

export function bookkeepingState(
  transaction: Pick<Transaction, "cleared" | "reconciled">,
): BookkeepingState {
  if (transaction.reconciled) return "reconciled";
  if (transaction.cleared) return "cleared";
  return "uncleared";
}

export const BOOKKEEPING_COPY: Record<BookkeepingState, { label: string; description: string }> = {
  reconciled: {
    label: "Reconciled",
    description: "Confirmed against a bank balance, so its financial fields are locked.",
  },
  cleared: { label: "Cleared", description: "Cleared: the bank has posted this payment. It is in the cleared balance." },
  uncleared: { label: "Uncleared", description: "The bank has not posted this payment yet. It is not in the cleared balance." },
};

/** Sources that are bank evidence, so their cleared state is the bank's word. */
const BANK_EVIDENCE_KINDS: ReadonlySet<SourceKind> = new Set<SourceKind>(["sms", "statement"]);

/** Only a bank message or a statement line may say the bank posted a row; a typed row never claims it. */
export function clearingDescription(
  transaction: Pick<Transaction, "origin" | "cleared" | "reconciled">,
): string {
  const state = bookkeepingState(transaction);
  const kind = sourceKind(transaction.origin);
  if (state === "reconciled" || BANK_EVIDENCE_KINDS.has(kind)) return BOOKKEEPING_COPY[state].description;
  if (state === "uncleared") {
    return "Not cleared yet. It is not in the cleared balance until a bank message or statement line matches it.";
  }
  return kind === "manual"
    ? "You entered this by hand, so it counts as cleared: the money has moved. It is in the cleared balance."
    : "Counted as cleared: the money has moved. It is in the cleared balance.";
}


/** Sources that change what a row is or who wrote it, so a row names them.
 *  Every row has a source; other kinds stay in the summary, dialog and filters. */
const NOTABLE_SOURCE_KINDS: ReadonlySet<SourceKind> = new Set<SourceKind>([
  "reconcile",
  "transfer",
  "mcp",
]);

export function isNotableSource(kind: SourceKind): boolean {
  return NOTABLE_SOURCE_KINDS.has(kind);
}

/** Always rendered, visually hidden where the row prints only exceptions, so
 *  assistive technology keeps the complete reading. */
export function rowProvenanceSummary(
  transaction: Pick<Transaction, "origin" | "cleared" | "reconciled">,
): string {
  const source = transactionSource(transaction);
  return `Source: ${source.label}. ${clearingDescription(transaction)}`;
}
