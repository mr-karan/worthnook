import { eq } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import type { NewTransaction, Transaction } from "../db/schema.ts";
import { accounts, transactions } from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import {
  RULE_WRITABLE_FIELDS,
  runRulesForWrite,
  type TxnLike,
} from "../rules/engine.ts";
import { learnCategory, relearnCategory } from "../rules/learn.ts";
import { resolveCategory } from "./category_suggester.ts";
import { ANNOTATION_FIELDS } from "./annotations.ts";
import { TRANSFER_LINK_FIELDS } from "./editable.ts";
import { insertTransactionRow, updateTransactionRow } from "./source_identity.ts";
import { deletePair, deleteTxnFully, findSibling, propagateEdit } from "./transfers.ts";
import { autoConvertIfUnambiguousInCommand } from "./card_payments.ts";

function toTxnLike(
  t: {
    accountId?: string | null;
    categoryId?: string | null;
    payeeName?: string | null;
    amountCents?: number | null;
    date?: string | null;
    notes?: string | null;
  },
): TxnLike {
  return {
    accountId: t.accountId ?? null,
    categoryId: t.categoryId ?? null,
    payeeName: t.payeeName ?? null,
    amountCents: t.amountCents ?? null,
    date: t.date ?? null,
    notes: t.notes ?? null,
  };
}

/** categoryId always follows the engine so a rule-cleared category does not fall back to the old one. */
function mergeRuledFields(
  base: {
    accountId: string;
    payeeName?: string | null;
    categoryId?: string | null;
    notes?: string | null;
  },
  ruled: TxnLike,
): { accountId: string; payeeName: string | null; categoryId: string | null; notes: string | null } {
  return {
    accountId: ruled.accountId ?? base.accountId,
    payeeName: ruled.payeeName ?? base.payeeName ?? null,
    categoryId: ruled.categoryId ?? null,
    notes: ruled.notes ?? base.notes ?? null,
  };
}

export type TransactionPatch = Partial<NewTransaction>;

/** The reconcile freeze restores these: a rule may still normalize an annotation on a locked row. */
const RULE_FROZEN_ON_RECONCILED: readonly string[] = RULE_WRITABLE_FIELDS.filter(
  (field) => !ANNOTATION_FIELDS.has(field),
);

/** Value-compared, so restating the row unchanged is not a financial edit. */
function lockedFieldsAttempted(
  existing: Transaction,
  partial: TransactionPatch,
): string[] {
  const current = existing as unknown as Record<string, unknown>;
  const requested = partial as Record<string, unknown>;
  const attempted = new Set<string>();
  for (const field of Object.keys(requested)) {
    if (ANNOTATION_FIELDS.has(field)) continue;
    const value = requested[field];
    if (value === undefined || value === current[field]) continue;
    attempted.add(field);
  }
  return [...attempted].sort();
}

export type PatchOutcome =
  | { ok: true; transaction: Transaction; before: Transaction }
  | { ok: false; status: 404 | 409 | 400; error: string };

/** Never throws for expected refusals; returns a typed outcome the caller maps to a status. */
export function patchTransaction(
  db: Db,
  id: string,
  partial: TransactionPatch,
  opts: { force?: boolean; learn?: boolean; relearn?: boolean } = {},
): PatchOutcome {
  const forced = opts.force === true;
  const existing = db
    .select()
    .from(transactions)
    .where(eq(transactions.id, id))
    .get();
  if (!existing) return { ok: false, status: 404, error: "Not found" };

  const normalizedPartial = { ...partial };
  // Validation runs before the reconcile lock so an unusable value answers 400, not 409.
  if (typeof normalizedPartial.payeeName === "string" && normalizedPartial.payeeName.trim().length === 0) {
    return { ok: false, status: 400, error: "Payee name cannot be empty" };
  }
  if (
    normalizedPartial.rewardPointsUsed !== undefined &&
    normalizedPartial.rewardPointsUsed !== null &&
    normalizedPartial.rewardPointsUsed < 0
  ) {
    return {
      ok: false,
      status: 400,
      error: "rewardPointsUsed is a count of points and cannot be negative.",
    };
  }
  // A leg's account and link are frozen; saying so beats a 200 that keeps the stored values.
  if (existing.transferGroupId) {
    const relinked = TRANSFER_LINK_FIELDS.filter((field) => field in normalizedPartial && normalizedPartial[field] !== existing[field]);
    if (relinked.length > 0) {
      return {
        ok: false,
        status: 409,
        error: `A transfer leg's ${relinked.join(", ")} cannot change. Delete the transfer and book it again.`,
      };
    }
  }
  // Lock check runs before transfer propagation. A mixed patch fails whole.
  const lockedOnReconciledRow = existing.reconciled && !forced;
  if (lockedOnReconciledRow) {
    const attempted = lockedFieldsAttempted(existing, normalizedPartial);
    if (attempted.length > 0) {
      return {
        ok: false,
        status: 409,
        error:
          `Transaction is reconciled (locked): ${attempted.join(", ")} cannot be changed. ` +
          `Pass force=true to override. Annotation fields (${[...ANNOTATION_FIELDS].join(", ")}, tags) stay editable.`,
      };
    }
  }

  const changesTransaction = Object.keys(normalizedPartial).length > 0;
  const next: Transaction = changesTransaction
    ? { ...existing, ...normalizedPartial, updatedAt: nowMs() }
    : { ...existing };

  // Rules run before recordCommand so their output rides the same write. Caller-named fields win.
  const explicitPatch = new Set(Object.keys(partial));
  const ruledFields = runRulesForWrite(db, toTxnLike(next), explicitPatch);
  const beforeRules = {
    accountId: next.accountId,
    payeeName: next.payeeName,
    categoryId: next.categoryId,
    notes: next.notes,
  };
  Object.assign(next, mergeRuledFields(next, ruledFields));
  // A rule may normalize notes on a reconciled row but must not move its account, category or payee.
  if (lockedOnReconciledRow) {
    const frozen = next as unknown as Record<string, unknown>;
    const stored = existing as unknown as Record<string, unknown>;
    for (const field of RULE_FROZEN_ON_RECONCILED) frozen[field] = stored[field];
  }
  const ruleChangedTransaction =
    next.accountId !== beforeRules.accountId ||
    next.payeeName !== beforeRules.payeeName ||
    next.categoryId !== beforeRules.categoryId ||
    next.notes !== beforeRules.notes;
  // A rule can change a field the patch never named.
  const willWrite = changesTransaction || ruleChangedTransaction;
  if (willWrite && !changesTransaction) next.updatedAt = nowMs();

  if (existing.transferGroupId) {
    const sibling = findSibling(db, existing);
    // Editing one leg propagates to the other, so a locked sibling blocks the edit.
    if (sibling?.reconciled && !forced) {
      return {
        ok: false,
        status: 409,
        error:
          "Transfer sibling is reconciled (locked). Pass force=true to override.",
      };
    }
    const frozen = next as unknown as Record<string, unknown>;
    const stored = existing as unknown as Record<string, unknown>;
    for (const field of TRANSFER_LINK_FIELDS) frozen[field] = stored[field];
    // A reconciled row keeps its category so a notes-only edit cannot bypass the lock.
    if (!lockedOnReconciledRow) next.categoryId = null;
    recordCommand(db, (tx) => {
      if (willWrite) {
        updateTransactionRow(tx, next);
      }
      if (sibling && willWrite) propagateEdit(tx, next, sibling);
    });
    const projected = db
      .select()
      .from(transactions)
      .where(eq(transactions.id, id))
      .get();
    const finalTransfer = projected ?? next;
    return { ok: true, transaction: finalTransfer, before: existing };
  }

  recordCommand(db, (tx) => {
    if (willWrite) {
      updateTransactionRow(tx, next);
    }
    // Inside the command, so a failed relearn rolls the category back with it.
    if (opts.relearn === true && next.categoryId !== null && next.payeeName !== null) {
      relearnCategory(tx, { payeeName: next.payeeName, categoryId: next.categoryId });
    }
  });

  const projected = db
    .select()
    .from(transactions)
    .where(eq(transactions.id, id))
    .get();
  const finalTransaction = projected ?? next;

  // Best-effort and after commit, so it never fails the edit.
  if (
    opts.learn !== false &&
    opts.relearn !== true &&
    normalizedPartial.categoryId != null &&
    finalTransaction.categoryId != null
  ) {
    learnCategory(db, {
      payeeName: finalTransaction.payeeName,
      categoryId: finalTransaction.categoryId,
    });
  }

  return { ok: true, transaction: finalTransaction, before: existing };
}

function chargeOf(tx: DbOrTx, row: NewTransaction, notes: string | null | undefined) {
  const account = tx.select({ kind: accounts.kind }).from(accounts).where(eq(accounts.id, row.accountId)).get();
  return account ? { notes: notes ?? null, amountCents: row.amountCents, accountKind: account.kind } : undefined;
}

/** One command for rules, insert and card conversion, so a failed POST cannot leave a booked expense a retry books twice; `explicit` fields beat rules. */
export function createTransaction(
  db: Db,
  row: NewTransaction,
  explicit: ReadonlySet<string>,
  options: { categoryHintId?: string; income?: boolean } = {},
): Transaction {
  const { categoryHintId, income } = options;
  return recordCommand(db, (tx) => {
    const ruled = runRulesForWrite(tx, toTxnLike(row), explicit);
    const resolved = !explicit.has("categoryId") && !ruled.categoryId && !row.transferAccountId
      ? resolveCategory(tx, { payeeName: ruled.payeeName, hintId: categoryHintId, charge: chargeOf(tx, row, ruled.notes), income }).categoryId
      : ruled.categoryId ?? null;
    const final = insertTransactionRow(tx, {
      ...row,
      ...mergeRuledFields(row, ruled),
      categoryId: resolved,
    });
    // A card-bill payment is a transfer, not spending; an explicit category is left alone.
    if (
      !explicit.has("categoryId") &&
      !ruled.categoryId &&
      !final.transferAccountId
    ) {
      const converted = autoConvertIfUnambiguousInCommand(tx, final.id);
      if (converted?.ok) return converted.primary;
    }
    return final;
  });
}

export type DeleteCoreResult =
  | { status: "deleted"; payloads: Transaction[] }
  | { status: "locked"; error: string }
  | { status: "not_found" };

export interface DeleteTransactionOptions {
  force?: boolean;
}

/** `payloads` holds the before-snapshot of every removed row, so an undo can re-create them. */
export function deleteTransactionCore(
  tx: DbOrTx,
  id: string,
  opts: DeleteTransactionOptions = {},
): DeleteCoreResult {
  const forced = opts.force === true;
  const existing = tx
    .select()
    .from(transactions)
    .where(eq(transactions.id, id))
    .get();
  if (!existing) return { status: "not_found" };

  if (existing.reconciled && !forced) {
    return {
      status: "locked",
      error: "Transaction is reconciled (locked). Pass force=true to override.",
    };
  }

  const sibling = existing.transferGroupId
    ? findSibling(tx, existing)
    : undefined;
  if (sibling?.reconciled && !forced) {
    return {
      status: "locked",
      error:
        "Transfer sibling is reconciled (locked). Pass force=true to override.",
    };
  }

  const payloads: Transaction[] = [existing, ...(sibling ? [sibling] : [])];
  if (sibling) deletePair(tx, existing, sibling);
  else deleteTxnFully(tx, id);
  return { status: "deleted", payloads };
}
