import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { budgets, categories, categoryGroups, categoryTargets, recurrences, transactions } from "../db/schema.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { nameField, textField, createdJson } from "./_fields.ts";
import { readJson, registerContracts } from "./_fields.ts";
import { categoryGroupResponse, categoryResponse, deletedResponse } from "./_responses.ts";
import { jsonError } from "../errors.ts";

const groupUpsertSchema = z.strictObject({
  id: z.string().min(1).optional(),
  name: nameField,
  isIncome: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
});
const groupPostSchema = z.strictObject({
  id: z.string().min(1).optional(), name: nameField.optional(),
  isIncome: z.boolean().optional(), sortOrder: z.number().int().optional(),
});

const categoryUpsertSchema = z.strictObject({
  id: z.string().min(1).optional(),
  name: nameField,
  groupId: z.string().min(1),
  color: z.number().int().nullable().optional(),
  icon: textField.nullable().optional(),
  hidden: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
});

const categoryPatchSchema = z.strictObject({
  name: nameField.optional(),
  groupId: z.string().min(1).optional(),
  color: z.number().int().nullable().optional(),
  icon: textField.nullable().optional(),
  hidden: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});
const categoryPostSchema = categoryPatchSchema.extend({ id: z.string().min(1).optional() });

const groups = new Hono<AppEnv>();

groups.get("/", (c) => {
  const db = c.get("db");
  return c.json({ groups: db.select().from(categoryGroups).all() });
});

groups.post("/", async (c) => {
  const db = c.get("db");
  const raw = await readJson(c);
  const supplied = groupPostSchema.parse(raw);
  const existing = supplied.id ? db.select().from(categoryGroups).where(eq(categoryGroups.id, supplied.id)).get() : undefined;
  const parsed = existing ? { ...existing, ...supplied } : groupUpsertSchema.parse(raw);
  const id = parsed.id ?? newId();
  const row = { id, name: parsed.name, isIncome: parsed.isIncome, sortOrder: parsed.sortOrder };
  recordCommand(db, (tx) => {
    if (existing) tx.update(categoryGroups).set(row).where(eq(categoryGroups.id, id)).run();
    else tx.insert(categoryGroups).values(row).run();
  });
  return createdJson(c, `/api/v1/category-groups/${row.id}`, { group: row });
});

groups.delete("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  // Categories store their group as a scalar (no SQLite FK), so deleting a live group would leave them dangling.
  const inUse = db.select({ id: categories.id }).from(categories).where(eq(categories.groupId, id)).limit(1).get();
  if (inUse) return jsonError(c, 409, "group_not_empty", "Category group still contains categories; move or delete them first");
  let removed = 0;
  recordCommand(db, (tx) => {
    const rows = tx
      .delete(categoryGroups)
      .where(eq(categoryGroups.id, id))
      .returning()
      .all();
    removed = rows.length;
  });
  if (removed === 0) return jsonError(c, 404, "not_found", "Not found");
  return c.json({ deleted: true, id });
});

const cats = new Hono<AppEnv>();

cats.get("/", (c) => {
  const db = c.get("db");
  return c.json({ categories: db.select().from(categories).all() });
});

cats.post("/", async (c) => {
  const db = c.get("db");
  const raw = await readJson(c);
  const supplied = categoryPostSchema.parse(raw);
  const existing = supplied.id ? db.select().from(categories).where(eq(categories.id, supplied.id)).get() : undefined;
  const parsed = existing ? { ...existing, ...supplied } : categoryUpsertSchema.parse(raw);
  const id = parsed.id ?? newId();
  const effectiveGroupId = parsed.groupId;
  const group = db.select({ id: categoryGroups.id }).from(categoryGroups).where(eq(categoryGroups.id, effectiveGroupId)).get();
  if (!group) return jsonError(c, 400, "unknown_group", "Category group not found");
  const row = {
    id,
    name: parsed.name,
    groupId: effectiveGroupId,
    color: parsed.color ?? null,
    icon: parsed.icon ?? null,
    hidden: parsed.hidden,
    sortOrder: parsed.sortOrder,
  };
  recordCommand(db, (tx) => {
    if (existing) tx.update(categories).set(row).where(eq(categories.id, id)).run();
    else tx.insert(categories).values(row).run();
  });
  return createdJson(c, `/api/v1/categories/${row.id}`, { category: row });
});

cats.patch("/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const partial = categoryPatchSchema.parse(await readJson(c));
  const existing = db
    .select()
    .from(categories)
    .where(eq(categories.id, id))
    .get();
  if (!existing) return jsonError(c, 404, "not_found", "Not found");
  const effectiveGroupId = partial.groupId ?? existing.groupId;
  const group = db.select({ id: categoryGroups.id }).from(categoryGroups).where(eq(categoryGroups.id, effectiveGroupId)).get();
  if (!group) return jsonError(c, 400, "unknown_group", "Category group not found");
  const next = {
    ...existing,
    ...partial,
    groupId: effectiveGroupId,
  };
  recordCommand(db, (tx) => {
    tx.update(categories).set(next).where(eq(categories.id, id)).run();
  });
  return c.json({ category: next });
});

cats.delete("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = db
    .select()
    .from(categories)
    .where(eq(categories.id, id))
    .get();
  if (!existing) return jsonError(c, 404, "not_found", "Not found");
  recordCommand(db, (tx) => {
    const at = nowMs();
    const affectedTxns = tx
      .select()
      .from(transactions)
      .where(eq(transactions.categoryId, id))
      .all();
    if (affectedTxns.length > 0) {
      tx.update(transactions)
        .set({ categoryId: null, updatedAt: at })
        .where(eq(transactions.categoryId, id))
        .run();
    }
    const affectedRecurrences = tx
      .select()
      .from(recurrences)
      .where(eq(recurrences.categoryId, id))
      .all();
    if (affectedRecurrences.length > 0) {
      tx.update(recurrences)
        .set({ categoryId: null, updatedAt: at })
        .where(eq(recurrences.categoryId, id))
        .run();
    }
    tx.delete(budgets).where(eq(budgets.categoryId, id)).run();
    tx.delete(categoryTargets).where(eq(categoryTargets.categoryId, id)).run();
    tx.delete(categories).where(eq(categories.id, id)).run();
  });
  return c.json({ deleted: true, id });
});

export const categoriesRouter = { groups, categories: cats };

registerContracts("/api/v1/category-groups", {
  "GET /": { responses: { 200: z.object({ groups: z.array(categoryGroupResponse) }) } },
  "POST /": { body: groupPostSchema, responses: { 201: z.object({ group: categoryGroupResponse }) } },
  "DELETE /:id": { responses: { 200: deletedResponse } },
});
registerContracts("/api/v1/categories", {
  "GET /": { responses: { 200: z.object({ categories: z.array(categoryResponse) }) } },
  "POST /": { body: categoryPostSchema, responses: { 201: z.object({ category: categoryResponse }) } },
  "PATCH /:id": { body: categoryPatchSchema, responses: { 200: z.object({ category: categoryResponse }) } },
  "DELETE /:id": { responses: { 200: deletedResponse } },
});
