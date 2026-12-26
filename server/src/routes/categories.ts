import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import { categories, categoryGroups } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { hasBudgetHistory, removeCategory } from "../repos/categories.ts";
import { type DbOrTx, newId, recordCommand } from "../repos/command.ts";
import { createdJson, nameField, textField } from "./_fields.ts";
import { operation } from "./operation.ts";

export const groupCreateSchema = z.strictObject({
  name: nameField,
  isIncome: z.boolean().default(false),
  isInvesting: z.boolean().optional(),
  sortOrder: z.number().int().default(0),
}).refine(group => !(group.isIncome && group.isInvesting), "An investing group cannot be income.");
const groupPatchSchema = z.strictObject({
  name: nameField.optional(),
  isIncome: z.boolean().optional(),
  isInvesting: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});

export const categoryCreateSchema = z.strictObject({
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

export function requireUserGroup(id: string) {
  if (id === canonicalCreditCardPaymentsGroupId()) {
    throw new DomainError("Manage card payment categories through Accounts.", 409, "card_payment_category");
  }
}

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

operation(groups, "GET", "/", "list_category_groups",
  "List category groups in display order.", null, (c) => c.json({
  groups: c.get("db").select().from(categoryGroups).orderBy(categoryGroups.sortOrder, categoryGroups.name).all(),
}));

operation(groups, "POST", "/", "create_category_group",
  "Add a spending, income or investing group.", groupCreateSchema, (c, input) => {
  const db = c.get("db");
  const row = { id: newId(), ...input, isInvesting: input.isInvesting ?? false };
  recordCommand(db, (tx) => { tx.insert(categoryGroups).values(row).run(); });
  return createdJson(c, `/api/v1/category-groups/${row.id}`, { group: row });
});

operation(groups, "PATCH", "/:id", "update_category_group",
  "Edit or reorder a category group.", groupPatchSchema, (c, partial) => {
  const db = c.get("db");
  const id = c.req.param("id");
  requireUserGroup(id);
  const existing = readGroup(db, id);
  const next = { ...existing, ...partial };
  if (next.isIncome && next.isInvesting) {
    throw new DomainError("An investing group cannot be income.", 400, "validation_failed");
  }
  if (!existing.isIncome && next.isIncome && hasBudgetHistory(db, eq(categories.groupId, id))) {
    throw new DomainError("A group with assignments or targets cannot become income.", 409, "budget_history");
  }
  recordCommand(db, (tx) => { tx.update(categoryGroups).set(next).where(eq(categoryGroups.id, id)).run(); });
  return c.json({ group: next });
});

operation(groups, "DELETE", "/:id", "delete_category_group",
  "Delete an empty category group.", null, (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  readGroup(db, id);
  const inUse = db.select({ id: categories.id }).from(categories).where(eq(categories.groupId, id)).limit(1).get();
  if (inUse) throw new DomainError("Category group still contains categories; move or delete them first", 409, "group_not_empty");
  recordCommand(db, (tx) => { tx.delete(categoryGroups).where(eq(categoryGroups.id, id)).run(); });
  return c.json({ deleted: true, id });
});

const cats = new Hono<AppEnv>();

operation(cats, "GET", "/", "list_categories",
  "List categories with their group IDs, including hidden ones.", null, (c) => c.json({
  categories: c.get("db").select().from(categories).orderBy(categories.sortOrder, categories.name).all(),
}));

operation(cats, "POST", "/", "create_category",
  "Create a category in an existing group.", categoryCreateSchema, (c, parsed) => {
  const db = c.get("db");
  requireUserGroup(parsed.groupId);
  readGroup(db, parsed.groupId);
  const row = { id: newId(), ...parsed, color: parsed.color ?? null, icon: parsed.icon ?? null };
  recordCommand(db, (tx) => { tx.insert(categories).values(row).run(); });
  return createdJson(c, `/api/v1/categories/${row.id}`, { category: row });
});

operation(cats, "PATCH", "/:id", "update_category",
  "Rename, move, reorder or hide a category.", categoryPatchSchema, (c, partial) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = readCategory(db, id);
  requireUserGroup(existing.groupId);
  const next = { ...existing, ...partial };
  requireUserGroup(next.groupId);
  const group = readGroup(db, next.groupId);
  if (existing.groupId !== next.groupId && group.isIncome && hasBudgetHistory(db, eq(categories.id, id))) {
    throw new DomainError("A category with assignments or targets cannot move to income.", 409, "budget_history");
  }
  recordCommand(db, (tx) => { tx.update(categories).set(next).where(eq(categories.id, id)).run(); });
  return c.json({ category: next });
});

/** Rows and bills in the category become uncategorised; its budgets, target and payee memories go with it. */
operation(cats, "DELETE", "/:id", "delete_category",
  "Delete a category and its budget history and targets.", null, (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  requireUserGroup(readCategory(db, id).groupId);
  recordCommand(db, tx => removeCategory(tx, id));
  return c.json({ deleted: true, id });
});

export const categoriesRouter = { groups, categories: cats };
