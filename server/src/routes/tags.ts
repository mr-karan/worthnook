import { max } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import type { Db } from "../db/index.ts";
import { changes } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { renameTagInReports } from "../reports/saved.ts";
import { type DbOrTx, insideCommand, recordCommand } from "../repos/command.ts";
import { hasTag, listTags, retag, sameTag, tagSet, tagSpelling } from "../transactions/tags.ts";
import { tagField } from "./_fields.ts";
import { operation } from "./operation.ts";

export const tagsRouter = new Hono<AppEnv>();

operation(tagsRouter, "GET", "/", "list_tags",
  "List every tag and how many transactions have it. Tag a transaction with create_transaction, update_transaction or bulk_update_transactions.", null,
  (c) => c.json({ tags: listTags(c.get("db")) }));

/** The result with the change just saved, so that a client can offer to undo it. Null if nothing changed, or inside make_changes, which returns its own. */
const saved = <T extends { changedCount: number }>(db: Db, result: T) => ({
  ...result,
  changeId: insideCommand() || !result.changedCount ? null : db.select({ id: max(changes.id) }).from(changes).get()?.id ?? null,
});

function requireTag(tx: DbOrTx, tag: string): string {
  const { has, spell } = tagSpelling(tx);
  if (!has(tag)) throw new DomainError(`No transaction has the tag ${tag}.`, 404, "tag_not_found");
  return spell(tag);
}

operation(tagsRouter, "PATCH", "/", "rename_tag",
  "Rename a tag on every transaction and in every saved report. The name of another tag merges the two.", z.strictObject({ tag: tagField, name: tagField }), (c, input) => {
  const db = c.get("db");
  const result = recordCommand(db, (tx) => {
    const from = requireTag(tx, input.tag);
    const to = sameTag(from, input.name) ? input.name : tagSpelling(tx).spell(input.name);
    const changedCount = retag(tx, hasTag([from]), (tags) => tagSet(tags.map((tag) => tag === from ? to : tag)));
    if (from !== to) renameTagInReports(tx, from, to);
    return { tag: to, changedCount };
  });
  return c.json(saved(db, result));
});

operation(tagsRouter, "DELETE", "/", "delete_tag",
  "Remove a tag from every transaction. The transactions stay. A saved report that filters by it shows no total until its filters change.", z.strictObject({ tag: tagField }), (c, input) => {
  const db = c.get("db");
  const result = recordCommand(db, (tx) => {
    const name = requireTag(tx, input.tag);
    return { deleted: true, tag: name, changedCount: retag(tx, hasTag([name]), (tags) => tags.filter((tag) => tag !== name)) };
  });
  return c.json(saved(db, result));
});
