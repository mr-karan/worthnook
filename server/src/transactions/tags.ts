import { and, inArray, notInArray, type SQL, sql } from "drizzle-orm";

import { transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { TAGS_MAX } from "../limits.ts";
import type { DbOrTx } from "../repos/command.ts";
import { nowMs } from "../time.ts";

const tagged = sql`${transactions.tags} <> '[]'`;
const byName = (a: string, b: string) => a.localeCompare(b, "en");
const fold = (tag: string) => tag.toLocaleLowerCase("en-US");

/** Each tag once, in one order, so equal sets are stored alike. */
export const tagSet = (tags: string[]) => [...new Set(tags)].sort(byName);

/** Rows with any of these tags, spelled as the ledger spells them. */
export const hasTag = (tags: string[]): SQL =>
  sql`(${tagged} AND EXISTS (SELECT 1 FROM json_each(${transactions.tags}) WHERE value IN (${sql.join(tags.map(tag => sql`${tag}`), sql`, `)})))`;

export function listTags(db: DbOrTx): Array<{ name: string; count: number }> {
  return db.all<{ name: string; count: number }>(sql`SELECT value AS name, count(*) AS count FROM ${transactions}, json_each(${transactions.tags})
    WHERE ${tagged} GROUP BY value`).sort((a, b) => byName(a.name, b.name));
}

/** Answers in the ledger's own spelling of a tag, whatever the case it is given in. `except` leaves out rows about to change. */
export function tagSpelling(db: DbOrTx, except: string[] = []) {
  const known = new Map(db.selectDistinct({ name: sql<string>`value` }).from(sql`${transactions}, json_each(${transactions.tags})`)
    .where(and(tagged, except.length ? notInArray(transactions.id, except) : undefined)).all().map(({ name }) => [fold(name), name]));
  return {
    has: (tag: string) => known.has(fold(tag)),
    spell: (tag: string) => known.get(fold(tag)) ?? tag,
    set: (tags: string[]) => tagSet([...new Map(tags.map(tag => [fold(tag), known.get(fold(tag)) ?? tag])).values()]),
  };
}

export const sameTag = (a: string, b: string) => fold(a) === fold(b);

/** Changes the tags of the rows that match, and returns how many differ. */
export function retag(tx: DbOrTx, where: SQL | undefined, change: (tags: string[]) => string[]): number {
  const at = nowMs();
  let changed = 0;
  for (const row of tx.select({ id: transactions.id, tags: transactions.tags }).from(transactions).where(where).all()) {
    const tags = change(row.tags);
    if (tags.length > TAGS_MAX) throw new DomainError(`A transaction can have at most ${TAGS_MAX} tags.`, 400, "too_many_tags", { transactionId: row.id });
    if (JSON.stringify(tags) === JSON.stringify(row.tags)) continue;
    tx.update(transactions).set({ tags, updatedAt: at }).where(sql`${transactions.id} = ${row.id}`).run();
    changed += 1;
  }
  return changed;
}

/** An undo can bring back a tag the ledger has since respelled. The ledger's spelling stays. */
export function respell(tx: DbOrTx, ids: string[]) {
  const { set } = tagSpelling(tx, ids);
  retag(tx, and(tagged, inArray(transactions.id, ids)), set);
}
