import { and, eq, inArray, ne } from "drizzle-orm";

import type { NewTransaction, Transaction } from "../db/schema.ts";
import { transactions, transactionTags } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { dayDiff, nowMs } from "../time.ts";
import { insertTransactionRow, updateTransactionRow, writableTransaction } from "./source_identity.ts";

export type LinkExistingTransferResult =
  | { ok: true; first: Transaction; second: Transaction }
  | { ok: false; error: string };

function mergeTransferNotes(
  primary: string | null,
  counterpart: string | null,
): string | null {
  if (primary === counterpart || counterpart === null) return primary;
  if (primary === null) return counterpart;
  return `${primary}\n${counterpart}`;
}

export type TransferPairing =
  | { ok: true; canonical: Transaction; canonicalNotes: string | null }
  | { ok: false; error: string };

/** A reconciled leg is canonical for date and notes; otherwise the negative leg is and notes merge. */
function resolveTransferPairing(
  first: Transaction,
  second: Transaction,
): TransferPairing {
  const reconciledEvidence = [first, second].filter((row) => row.reconciled);
  const canonical = reconciledEvidence[0] ?? (
    first.amountCents < 0 ? first : second
  );
  const counterpart = canonical.id === first.id ? second : first;
  if (
    reconciledEvidence.some(
      (row) => row.date !== canonical.date || row.notes !== canonical.notes,
    )
  ) {
    return { ok: false, error: "Reconciled transfer evidence cannot be rewritten" };
  }
  const canonicalNotes = reconciledEvidence.length > 0
    ? canonical.notes
    : mergeTransferNotes(canonical.notes, counterpart.notes);
  return { ok: true, canonical, canonicalNotes };
}

/** Repair path for independent SMS legs: both existing ids survive. */
export function linkExistingTransferPair(
  db: DbOrTx,
  firstId: string,
  secondId: string,
): LinkExistingTransferResult {
  if (firstId === secondId) {
    return { ok: false, error: "Transfer legs must be different transactions" };
  }
  const rows = db
    .select()
    .from(transactions)
    .where(inArray(transactions.id, [firstId, secondId]))
    .all();
  const first = rows.find((r) => r.id === firstId);
  const second = rows.find((r) => r.id === secondId);
  if (!first || !second) {
    return { ok: false, error: "Both transfer legs must exist" };
  }
  if (first.accountId === second.accountId) {
    return { ok: false, error: "Transfer legs must use different accounts" };
  }
  if (first.amountCents === 0 || first.amountCents !== -second.amountCents) {
    return { ok: false, error: "Transfer amounts must be exact opposites" };
  }
  if (Math.abs(dayDiff(first.date, second.date)) > 3) {
    return { ok: false, error: "Transfer dates must be within three days" };
  }
  for (const row of [first, second]) {
    if (row.transferGroupId || row.transferAccountId) {
      return {
        ok: false,
        error: "Transactions already have an incompatible structural role",
      };
    }
  }

  return recordCommand(db, (tx) => {
    const pairing = resolveTransferPairing(first, second);
    if (!pairing.ok) return pairing;
    const { canonical, canonicalNotes } = pairing;
    const groupId = newId();
    const at = nowMs();
    const firstNext: Transaction = {
      ...first,
      categoryId: null,
      transferAccountId: second.accountId,
      transferGroupId: groupId,
      date: canonical.date,
      notes: canonicalNotes,
      updatedAt: at,
    };
    const secondNext: Transaction = {
      ...second,
      categoryId: null,
      transferAccountId: first.accountId,
      transferGroupId: groupId,
      date: canonical.date,
      notes: canonicalNotes,
      updatedAt: at,
    };
    for (const row of [firstNext, secondNext]) {
      tx.update(transactions).set(writableTransaction(row)).where(eq(transactions.id, row.id)).run();
    }
    return { ok: true, first: firstNext, second: secondNext };
  });
}

/** The other leg of a transfer: the row sharing this row's transferGroupId. */
export function findSibling(
  db: DbOrTx,
  row: Pick<Transaction, "id" | "transferGroupId">,
): Transaction | undefined {
  if (!row.transferGroupId) return undefined;
  return db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.transferGroupId, row.transferGroupId),
        ne(transactions.id, row.id),
      ),
    )
    .get();
}

/** What a generated leg may copy from the row it mirrors. */
export interface TransferLegSource {
  accountId: string;
  amountCents: number;
  date: string;
  notes?: string | null;
}

/**
 * The server's inferred counterpart leg, built column by column so a new schema
 * column must be decided here. A spread once let a synthetic leg claim the bank
 * cleared it and a person reviewed it. Shared with card_payments/commands.ts.
 */
export function synthesiseTransferLeg(
  primary: TransferLegSource,
  target: { accountId: string; transferGroupId: string; at: number },
): NewTransaction {
  return {
    id: newId(),
    accountId: target.accountId,
    categoryId: null,
    payeeName: null,
    amountCents: -primary.amountCents,
    date: primary.date,
    occurredAt: null,
    notes: primary.notes ?? null,
    cleared: false,
    reconciled: false,
    origin: "transfer",
    originRef: null,
    transferAccountId: primary.accountId,
    transferGroupId: target.transferGroupId,
    bookingReference: null,
    documentReference: null,
    rewardPointsUsed: null,
    planAmountOverrideCents: null,
    originalAmountCents: null,
    originalCurrency: null,
    createdAt: target.at,
    updatedAt: target.at,
  };
}

/** `primary.transferAccountId` names the mirror's account. */
export function createTransferPair(
  db: DbOrTx,
  primary: NewTransaction,
): { primary: NewTransaction; mirror: NewTransaction } {
  return recordCommand(db, (tx) => {
    const targetAccountId = primary.transferAccountId;
    if (!targetAccountId) {
      throw new Error(
        "createTransferPair: primary.transferAccountId is required",
      );
    }
    const groupId = newId();
    const at = primary.updatedAt ?? nowMs();

    const primaryRow: NewTransaction = {
      ...primary,
      categoryId: null,
      transferGroupId: groupId,
    };

    const mirror: NewTransaction = synthesiseTransferLeg(primaryRow, {
      accountId: targetAccountId,
      transferGroupId: groupId,
      at,
    });

    // Only the primary carries a source identity, so only this insert can clash with the index.
    insertTransactionRow(tx, primaryRow);

    tx.insert(transactions).values(mirror).run();

    return { primary: primaryRow, mirror };
  });
}

/** Writes the sibling directly, never through the PATCH route, so an edit cannot loop. */
export function propagateEdit(
  db: DbOrTx,
  editedLeg: Pick<Transaction, "amountCents" | "date" | "notes" | "updatedAt">,
  sibling: Transaction,
): Transaction {
  return recordCommand(db, (tx) => {
    const siblingNext: Transaction = {
      ...sibling,
      amountCents: -editedLeg.amountCents,
      date: editedLeg.date,
      notes: editedLeg.notes,
      categoryId: null,
      updatedAt: editedLeg.updatedAt,
    };
    updateTransactionRow(tx, siblingNext);

    return siblingNext;
  });
}

export function deletePair(
  db: DbOrTx,
  row: Pick<Transaction, "id">,
  sibling: Transaction | undefined,
): void {
  return recordCommand(db, (tx) => {
    for (const transactionId of [row.id, ...(sibling ? [sibling.id] : [])]) {
      deleteTxnFully(tx, transactionId);
    }
  });
}

/** Remove every row-owned record along with its ledger row. A capture keeps its status; the foreign key clears its link. */
export function deleteTxnFully(db: DbOrTx, transactionId: string): void {
  db.delete(transactionTags).where(eq(transactionTags.transactionId, transactionId)).run();
  db.delete(transactions).where(eq(transactions.id, transactionId)).run();
}
