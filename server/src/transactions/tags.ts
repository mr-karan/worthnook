import { and, eq, inArray } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import {
  tags,
  transactionTags,
  transactions,
  type Transaction,
  type TransactionTag,
} from "../db/schema.ts";
import type { DbOrTx } from "../repos/command.ts";
import { recordCommand } from "../repos/command.ts";

export type TransactionTagView = {
  id: string;
  name: string;
  color: number | null;
};

export type TransactionWithTags = Transaction & { tags: TransactionTagView[] };

/** Runs after the page query: joining links before limit/cursor duplicates tagged rows and corrupts keyset pagination. */
export function attachTransactionTags(
  db: DbOrTx,
  rows: Transaction[],
): TransactionWithTags[] {
  if (rows.length === 0) return [];
  const rowsByTransaction = new Map<string, TransactionTagView[]>();
  for (const row of rows) rowsByTransaction.set(row.id, []);
  const links = db
    .select({
      transactionId: transactionTags.transactionId,
      id: tags.id,
      name: tags.name,
      color: tags.color,
    })
    .from(transactionTags)
    .innerJoin(tags, eq(transactionTags.tagId, tags.id))
    .where(inArray(transactionTags.transactionId, rows.map((row) => row.id)))
    .all();
  for (const link of links) {
    rowsByTransaction.get(link.transactionId)?.push({
      id: link.id,
      name: link.name,
      color: link.color,
    });
  }
  for (const attached of rowsByTransaction.values()) {
    attached.sort((a, b) =>
      a.name.localeCompare(b.name, "en-US", { sensitivity: "base" }) ||
      a.id.localeCompare(b.id),
    );
  }
  return rows.map((row) => ({ ...row, tags: rowsByTransaction.get(row.id) ?? [] }));
}

export type TagMembershipOutcome =
  | { ok: true; transaction: Transaction }
  | { ok: false; status: 400 | 404; error: string };

type TagMembershipChange =
  | { ok: true; removals: TransactionTag[]; additions: string[] }
  | { ok: false; status: 400; error: string };

/** The requested set is complete, never a delta. */
function diffTagMembership(
  db: DbOrTx,
  transactionId: string,
  requestedTagIds: readonly string[],
): TagMembershipChange {
  const tagIds = [...new Set(requestedTagIds)];
  const existing = db
    .select()
    .from(transactionTags)
    .where(eq(transactionTags.transactionId, transactionId))
    .all()
    .sort((a, b) => (a.tagId < b.tagId ? -1 : a.tagId > b.tagId ? 1 : 0));
  const tagsById = new Map(
    (tagIds.length === 0
      ? []
      : db.select().from(tags).where(inArray(tags.id, tagIds)).all()
    ).map((row) => [row.id, row] as const),
  );
  const missing = tagIds.filter((tagId) => !tagsById.has(tagId));
  if (missing.length > 0) {
    return {
      ok: false,
      status: 400,
      error: `One or more tags do not exist: ${missing.join(", ")}`,
    };
  }
  const attached = new Set(existing.map((link) => link.tagId));
  const requested = new Set(tagIds);
  return {
    ok: true,
    removals: existing.filter((link) => !requested.has(link.tagId)),
    additions: tagIds.filter((tagId) => !attached.has(tagId)),
  };
}

/** Tags are annotations (ANNOTATION_FIELDS), so they stay editable without force on reconciled and transfer rows. */
export function setTransactionTags(
  db: Db,
  transactionId: string,
  requestedTagIds: string[],
): TagMembershipOutcome {
  const transaction = db
    .select()
    .from(transactions)
    .where(eq(transactions.id, transactionId))
    .get();
  if (!transaction) return { ok: false, status: 404, error: "Not found" };
  const change = diffTagMembership(db, transactionId, requestedTagIds);
  if (!change.ok) return change;
  const { removals, additions } = change;
  if (removals.length === 0 && additions.length === 0) {
    return { ok: true, transaction };
  }
  recordCommand(db, (tx) => {
    for (const link of removals) {
      tx.delete(transactionTags)
        .where(and(eq(transactionTags.transactionId, link.transactionId), eq(transactionTags.tagId, link.tagId)))
        .run();
    }
    for (const tagId of additions) {
      tx.insert(transactionTags).values({ transactionId, tagId }).run();
    }
  });
  return { ok: true, transaction };
}
