import { and, eq, gte, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";

import { TRACKING_KINDS_SQL } from "../accounts/kinds.ts";
import { normalizePayee } from "../ai/payee_normalizer.ts";
import { listUsers } from "../auth/users.ts";
import type { Db } from "../db/index.ts";
import { accounts, smsCaptures, transactions, type Transaction } from "../db/schema.ts";
import { addDays, dayDiff } from "../time.ts";
import { linkExistingTransferPair } from "./transfers.ts";

/** What the evidence behind a newly booked row says about the other side of a move between own accounts. */
export interface TransferEvidence {
  /** A bank reference the evidence prints, already checked against its text. */
  bankRef: string | null;
  /** The raw text behind the row, searched for the other side's reference. */
  text: string;
  /** The payee was a household member's name. */
  selfTransfer: boolean;
}

const SHARED_REFERENCE_DAYS = 3;
const SELF_TRANSFER_DAYS = 1;
const SMS_REF_PREFIX = "sms:ref:";

/** Pairs only on unambiguous evidence (one shared bank reference, else one household-named opposite row a day apart), so the move is a transfer, not spending plus income. */
export function pairOwnTransfer(db: Db, rowId: string, evidence: TransferEvidence): boolean {
  const row = db.select().from(transactions).where(eq(transactions.id, rowId)).get();
  if (!row || row.amountCents === 0 || row.reconciled || row.transferGroupId || row.transferAccountId) return false;
  const pool = oppositeRows(db, row);
  const byReference = pool.filter((candidate) => sharesReference(row, evidence, candidate));
  if (byReference.length > 1) return false;
  let counterpart = byReference[0];
  if (!counterpart && evidence.selfTransfer) {
    const names = listUsers(db).map((user) => user.name);
    const byName = pool.filter((candidate) =>
      Math.abs(dayDiff(candidate.date, row.date)) <= SELF_TRANSFER_DAYS && namesHousehold(db, candidate, names));
    if (byName.length !== 1) return false;
    counterpart = byName[0];
  }
  if (!counterpart) return false;
  return linkExistingTransferPair(db, row.id, counterpart.id).ok;
}

/** Unlinked rows of the opposite amount on another on-budget, non-tracking account within the reference window. */
function oppositeRows(db: Db, row: Transaction): Transaction[] {
  return db.select({ row: transactions }).from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(
      ne(transactions.id, row.id),
      ne(transactions.accountId, row.accountId),
      eq(transactions.amountCents, -row.amountCents),
      gte(transactions.date, addDays(row.date, -SHARED_REFERENCE_DAYS)),
      lte(transactions.date, addDays(row.date, SHARED_REFERENCE_DAYS)),
      isNull(transactions.transferGroupId),
      isNull(transactions.transferAccountId),
      eq(transactions.reconciled, false),
      ne(transactions.origin, "reconcile"),
      eq(accounts.onBudget, true),
      sql`${accounts.kind} NOT IN (${sql.raw(TRACKING_KINDS_SQL)})`,
    ))
    .all()
    .map(({ row: candidate }) => candidate);
}

function referenceOf(row: Transaction): string | null {
  return row.originRef?.startsWith(SMS_REF_PREFIX) ? row.originRef.slice(SMS_REF_PREFIX.length) : null;
}

function printed(text: string, reference: string): boolean {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, "").includes(reference.toUpperCase().replace(/[^A-Z0-9]/g, ""));
}

/** Two bank messages print the same reference, or one side's reference appears in the other side's text. */
function sharesReference(row: Transaction, evidence: TransferEvidence, candidate: Transaction): boolean {
  const own = evidence.bankRef ?? referenceOf(row);
  const theirs = referenceOf(candidate);
  if (own !== null && own === theirs) return true;
  if (theirs !== null && printed(evidence.text, theirs)) return true;
  return own !== null && printed(`${candidate.payeeName ?? ""} ${candidate.notes ?? ""}`, own);
}

const capturedDraft = z.object({ selfTransfer: z.boolean().optional() });

/** The stored row names a household member, or the bank message that booked it did. */
function namesHousehold(db: Db, candidate: Transaction, names: string[]): boolean {
  if (normalizePayee(candidate.payeeName, names).isSelf) return true;
  const capture = db.select({ draftJson: smsCaptures.draftJson }).from(smsCaptures)
    .where(eq(smsCaptures.transactionId, candidate.id)).get();
  if (!capture?.draftJson) return false;
  const draft = capturedDraft.safeParse(JSON.parse(capture.draftJson));
  return draft.success && draft.data.selfTransfer === true;
}
