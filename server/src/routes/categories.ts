import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import type { DbOrTx } from "../repos/command.ts";
import { budgets, categories, categoryGroups, categoryTargets, recurrences, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { forgetCategory } from "../transactions/payee_memory.ts";
import { createdJson, nameField, readJson, textField } from "./_fields.ts";

const groupCreateSchema = z.strictObject({
  name: nameField,
  isIncome: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
});
const groupPatchSchema = z.strictObject({
  name: nameField.optional(),
  isIncome: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

const categoryCreateSchema = z.strictObject({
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

function readGroup(db: DbOrTx, id: string) {
  const row = db.select().from(categoryGroups).where(eq(categoryGroups.id, id)).get();
  if (!row) throw new DomainError(`Category group not found: ${id}`, 404, "group_not_found");
  return row;
}

function readCategory(db: DbOrTx, id: string) {
  const row = db.select().from(categories).where(eq(categories.id, id)).get();
  if (!row) throw new DomainError(`Category not found: ${id}`, 404, "category_not_found");
  return row;
}

const groups = new Hono<AppEnv>();

groups.get("/", (c) => c.json({
  groups: c.get("db").select().from(categoryGroups).orderBy(categoryGroups.sortOrder, categoryGroups.name).all(),
}));

groups.post("/", async (c) => {
  const db = c.get("db");
  const row = { id: newId(), ...groupCreateSchema.parse(await readJson(c)) };
  recordCommand(db, (tx) => { tx.insert(categoryGroups).values(row).run(); });
  return createdJson(c, `/api/v1/category-groups/${row.id}`, { group: row });
});

groups.patch("/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const partial = groupPatchSchema.parse(await readJson(c));
  const next = { ...readGroup(db, id), ...partial };
  recordCommand(db, (tx) => { tx.update(categoryGroups).set(next).where(eq(categoryGroups.id, id)).run(); });
  return c.json({ group: next });
});

groups.delete("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  readGroup(db, id);
  const inUse = db.select({ id: categories.id }).from(categories).where(eq(categories.groupId, id)).limit(1).get();
  if (inUse) throw new DomainError("Category group still contains categories; move or delete them first", 409, "group_not_empty");
  recordCommand(db, (tx) => { tx.delete(categoryGroups).where(eq(categoryGroups.id, id)).run(); });
  return c.json({ deleted: true, id });
});

const cats = new Hono<AppEnv>();

cats.get("/", (c) => c.json({
  categories: c.get("db").select().from(categories).orderBy(categories.sortOrder, categories.name).all(),
}));

cats.post("/", async (c) => {
  const db = c.get("db");
  const parsed = categoryCreateSchema.parse(await readJson(c));
  readGroup(db, parsed.groupId);
  const row = { id: newId(), ...parsed, color: parsed.color ?? null, icon: parsed.icon ?? null };
  recordCommand(db, (tx) => { tx.insert(categories).values(row).run(); });
  return createdJson(c, `/api/v1/categories/${row.id}`, { category: row });
});

cats.patch("/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const partial = categoryPatchSchema.parse(await readJson(c));
  const next = { ...readCategory(db, id), ...partial };
  readGroup(db, next.groupId);
  recordCommand(db, (tx) => { tx.update(categories).set(next).where(eq(categories.id, id)).run(); });
  return c.json({ category: next });
});

/** Rows and bills in the category become uncategorised; its budgets, target and payee memories go with it. */
cats.delete("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  readCategory(db, id);
  recordCommand(db, (tx) => {
    const at = nowMs();
    tx.update(transactions).set({ categoryId: null, updatedAt: at }).where(eq(transactions.categoryId, id)).run();
    tx.update(recurrences).set({ categoryId: null, updatedAt: at }).where(eq(recurrences.categoryId, id)).run();
    tx.delete(budgets).where(eq(budgets.categoryId, id)).run();
    tx.delete(categoryTargets).where(eq(categoryTargets.categoryId, id)).run();
    forgetCategory(tx, id);
    tx.delete(categories).where(eq(categories.id, id)).run();
  });
  return c.json({ deleted: true, id });
});

export const categoriesRouter = { groups, categories: cats };
