import { and, eq, ne } from "drizzle-orm";

import type { NewTransaction, Transaction } from "../db/schema.ts";
import { transactions } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { tagSpelling } from "./tags.ts";

export function transferNotes(out: string | null, into: string | null) {
  return out === into ? out : [out, into].filter(notes => notes !== null).join("\n");
}

/** Links two stored opposite rows as one transfer; both ids survive. The negative leg is canonical for the date; notes merge. */
export function linkTransferPair(tx: DbOrTx, first: Transaction, second: Transaction): { first: Transaction; second: Transaction } {
  const [out, into] = first.amountCents < 0 ? [first, second] : [second, first];
  const shared = {
    categoryId: null,
    transferGroupId: newId(),
    date: out.date,
    notes: transferNotes(out.notes, into.notes),
    updatedAt: nowMs(),
  };
  const next = {
    first: { ...first, ...shared, transferAccountId: second.accountId },
    second: { ...second, ...shared, transferAccountId: first.accountId },
  };
  for (const row of [next.first, next.second]) tx.update(transactions).set(row).where(eq(transactions.id, row.id)).run();
  return next;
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
      tags: primary.tags?.length ? tagSpelling(tx).set(primary.tags) : [],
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
