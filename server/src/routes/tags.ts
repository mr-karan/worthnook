import { asc, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { tags } from "../db/schema.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { nameField, createdJson } from "./_fields.ts";
import { readJson, registerContracts } from "./_fields.ts";
import { tagResponse } from "./_responses.ts";

const createTagSchema = z.strictObject({
  name: nameField,
  color: z.number().int().nullable().optional(),
});
const tagsQuery = z.strictObject({});

export const tagsRouter = new Hono<AppEnv>();

tagsRouter.get("/", (c) => {
  tagsQuery.parse(c.req.query());
  const db = c.get("db");
  const rows = db.select().from(tags).orderBy(asc(tags.name), asc(tags.id)).all();
  return c.json({ tags: rows });
});

tagsRouter.post("/", async (c) => {
  const db = c.get("db");
  const parsed = createTagSchema.parse(await readJson(c));
  const name = parsed.name.trim();
  // One tag per name, ignoring case: asking for a name that exists returns it.
  const existing = db.select().from(tags).where(sql`lower(${tags.name}) = lower(${name})`).get();
  if (existing) return c.json({ tag: existing }, 200);

  const row = {
    id: newId(),
    name,
    color: parsed.color ?? null,
    createdAt: nowMs(),
  };
  recordCommand(db, (tx) => {
    tx.insert(tags).values(row).run();
  });
  return createdJson(c, `/api/v1/tags/${row.id}`, { tag: row });
});

registerContracts("/api/v1/tags", {
  "GET /": { query: tagsQuery, responses: { 200: z.object({ tags: z.array(tagResponse) }) } },
  "POST /": { body: createTagSchema, responses: { 200: z.object({ tag: tagResponse }), 201: z.object({ tag: tagResponse }) } },
});
