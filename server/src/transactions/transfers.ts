import { and, eq, inArray, ne } from "drizzle-orm";

import type { NewTransaction, Transaction } from "../db/schema.ts";
import { transactions } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { dayDiff, nowMs } from "../time.ts";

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

/** The negative leg is canonical for the date; notes merge. */
function resolveTransferPairing(first: Transaction, second: Transaction): { canonical: Transaction; canonicalNotes: string | null } {
  const canonical = first.amountCents < 0 ? first : second;
  const counterpart = canonical.id === first.id ? second : first;
  return { canonical, canonicalNotes: mergeTransferNotes(canonical.notes, counterpart.notes) };
}

/** Links two stored opposite rows as one transfer; both ids survive. */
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
    const { canonical, canonicalNotes } = resolveTransferPairing(first, second);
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
      tx.update(transactions).set(row).where(eq(transactions.id, row.id)).run();
    }
    return { ok: true as const, first: firstNext, second: secondNext };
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

/** Built column by column, never spread, so a synthetic leg cannot inherit `cleared` from the row it mirrors. */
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
    origin: "transfer",
    transferAccountId: primary.accountId,
    transferGroupId: target.transferGroupId,
    recurrenceId: null,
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

    tx.insert(transactions).values(primaryRow).run();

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
    tx.update(transactions).set(siblingNext).where(eq(transactions.id, sibling.id)).run();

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

export function deleteTxnFully(db: DbOrTx, transactionId: string): void {
  db.delete(transactions).where(eq(transactions.id, transactionId)).run();
}
