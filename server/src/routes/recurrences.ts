import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import type { Db } from "../db/index.ts";
import { accounts, categories, recurrences } from "../db/schema.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { nameField, textField, ymdField, createdJson } from "./_fields.ts";
import { readJson, registerContracts } from "./_fields.ts";
import { deletedResponse } from "./_responses.ts";
import { jsonError } from "../errors.ts";

const upsertSchema = z.strictObject({
  id: z.string().min(1).optional(),
  accountId: z.string().min(1),
  categoryId: z.string().nullable().optional(),
  payeeName: nameField.nullable().optional(),
  amountCents: z.number().int(),
  notes: textField.nullable().optional(),
  cadence: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(12).optional(),
  nextDate: ymdField,
  anchorDay: z.number().int().min(1).max(31).nullable().optional(),
});

const postSchema = upsertSchema.omit({ id: true }).partial().extend({ id: z.string().min(1).optional() });
const patchSchema = postSchema.omit({ id: true });

export const recurrencesRouter = new Hono<AppEnv>();

function validateReferences(
  db: Db,
  row: { accountId: string; categoryId: string | null },
): string | null {
  const account = db.select().from(accounts).where(eq(accounts.id, row.accountId)).get();
  if (!account || account.archived) return "Account not found or archived";
  if (row.categoryId && !db.select({ id: categories.id }).from(categories).where(eq(categories.id, row.categoryId)).get()) return "Category not found";
  return null;
}

recurrencesRouter.get("/", (c) => {
  const db = c.get("db");
  return c.json({ recurrences: db.select().from(recurrences).all() });
});

recurrencesRouter.post("/", async (c) => {
  const db = c.get("db");
  const raw = await readJson(c);
  const supplied = postSchema.parse(raw);
  const existing = supplied.id ? db.select().from(recurrences).where(eq(recurrences.id, supplied.id)).get() : undefined;
  const parsed = existing ? { ...existing, ...supplied } : upsertSchema.parse(raw);
  const id = parsed.id ?? newId();
  const at = nowMs();
  const row = {
    id,
    accountId: parsed.accountId,
    categoryId: parsed.categoryId ?? null,
    payeeName: parsed.payeeName ?? null,
    amountCents: parsed.amountCents,
    notes: parsed.notes ?? null,
    cadence: parsed.cadence,
    interval: parsed.interval ?? 1,
    nextDate: parsed.nextDate,
    anchorDay: parsed.anchorDay ?? null,
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
  const referenceError = validateReferences(db, row);
  if (referenceError) return jsonError(c, 404, "not_found", referenceError);
  recordCommand(db, (tx) => {
    if (existing) tx.update(recurrences).set(row).where(eq(recurrences.id, id)).run();
    else tx.insert(recurrences).values(row).run();
  });
  return createdJson(c, `/api/v1/recurrences/${row.id}`, { recurrence: row });
});

recurrencesRouter.patch("/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const partial = patchSchema.parse(await readJson(c));
  const existing = db
    .select()
    .from(recurrences)
    .where(eq(recurrences.id, id))
    .get();
  if (!existing) return jsonError(c, 404, "not_found", "Not found");
  const next = { ...existing, ...partial, updatedAt: nowMs() };
  const referenceError = validateReferences(db, next);
  if (referenceError) return jsonError(c, 404, "not_found", referenceError);
  recordCommand(db, (tx) => {
    tx.update(recurrences).set(next).where(eq(recurrences.id, id)).run();
  });
  return c.json({ recurrence: next });
});

recurrencesRouter.delete("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  let removed = 0;
  recordCommand(db, (tx) => {
    const rows = tx
      .delete(recurrences)
      .where(eq(recurrences.id, id))
      .returning()
      .all();
    removed = rows.length;
  });
  if (removed === 0) return jsonError(c, 404, "not_found", "Not found");
  return c.json({ deleted: true, id });
});

const recurrenceResponse = z.object({
  id: z.string(), accountId: z.string(), amountCents: z.number().int(),
  cadence: z.enum(["daily", "weekly", "monthly", "yearly"]), interval: z.number().int(),
  nextDate: z.string(), createdAt: z.number().int(), updatedAt: z.number().int(),
}).loose();
registerContracts("/api/v1/recurrences", {
  "GET /": { responses: { 200: z.object({ recurrences: z.array(recurrenceResponse) }) } },
  "POST /": { body: postSchema, responses: { 201: z.object({ recurrence: recurrenceResponse }) } },
  "PATCH /:id": { body: patchSchema, responses: { 200: z.object({ recurrence: recurrenceResponse }) } },
  "DELETE /:id": { responses: { 200: deletedResponse } },
});
