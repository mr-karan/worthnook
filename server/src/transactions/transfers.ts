import { and, eq, ne } from "drizzle-orm";

import type { NewTransaction, Transaction } from "../db/schema.ts";
import { transactions } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { insertTransaction } from "./authors.ts";
import { keptMark, refuseReconciled } from "./reconciled.ts";
import { tagSpelling } from "./tags.ts";

export function transferNotes(out: string | null, into: string | null) {
  return out === into ? out : [out, into].filter(notes => notes !== null).join("\n");
}

/** Links two stored opposite rows as one transfer; both ids survive. The negative leg is canonical for the date; notes merge. */
export function linkTransferPair(tx: DbOrTx, first: Transaction, second: Transaction, changeReconciled?: boolean): { first: Transaction; second: Transaction } {
  const [out, into] = first.amountCents < 0 ? [first, second] : [second, first];
  const shared = {
    categoryId: null,
    transferGroupId: newId(),
    date: out.date,
    notes: transferNotes(out.notes, into.notes),
    updatedAt: nowMs(),
  };
  for (const row of [first, second]) refuseReconciled(row, { date: out.date }, changeReconciled);
  const leg = (row: Transaction, other: Transaction) =>
    ({ ...row, ...shared, transferAccountId: other.accountId, reconciledAt: keptMark(row, shared) });
  const next = { first: leg(first, second), second: leg(second, first) };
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
  cleared?: boolean;
}

/** Built column by column, never spread. Both legs start with the same `cleared`; after that each bank clears its own. */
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
    cleared: primary.cleared ?? false,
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

    insertTransaction(tx, primaryRow);
    insertTransaction(tx, mirror);

    return { primary: primaryRow, mirror };
  });
}

/** Writes the sibling directly, never through the PATCH route, so an edit cannot loop. */
export function propagateEdit(
  db: DbOrTx,
  editedLeg: Pick<Transaction, "amountCents" | "date" | "notes" | "updatedAt">,
  sibling: Transaction,
  changeReconciled?: boolean,
): Transaction {
  return recordCommand(db, (tx) => {
    const counted = { amountCents: -editedLeg.amountCents, date: editedLeg.date };
    refuseReconciled(sibling, counted, changeReconciled);
    const siblingNext: Transaction = {
      ...sibling,
      ...counted,
      reconciledAt: keptMark(sibling, counted),
      notes: editedLeg.notes,
      categoryId: null,
      updatedAt: editedLeg.updatedAt,
    };
    tx.update(transactions).set(siblingNext).where(eq(transactions.id, sibling.id)).run();

    return siblingNext;
  });
}
