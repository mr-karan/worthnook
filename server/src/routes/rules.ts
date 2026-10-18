import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { rules, type Rule } from "../db/schema.ts";
import { newId } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { ruleActionsSchema, ruleTriggerSchema } from "../rules/schema.ts";
import { readJson, registerContracts, createdJson } from "./_fields.ts";
import { jsonError } from "../errors.ts";

const RULES_EXPORT_VERSION = 1;

const createSchema = z.strictObject({
  name: z.string().min(1).max(200),
  enabled: z.boolean().default(true),
  stage: z.enum(["pre", "main", "post"]).default("main"),
  priority: z.number().int().default(100),
  triggerType: z.enum(["user", "learned"]).default("user"),
  triggerPayload: ruleTriggerSchema,
  actionPayload: ruleActionsSchema,
});

// Sparse edits must not inherit the defaults applied to new rules.
const patchSchema = z.strictObject({
  name: z.string().min(1).max(200).optional(),
  enabled: z.boolean().optional(),
  stage: z.enum(["pre", "main", "post"]).optional(),
  priority: z.number().int().optional(),
  triggerType: z.enum(["user", "learned"]).optional(),
  triggerPayload: ruleTriggerSchema.optional(),
  actionPayload: ruleActionsSchema.optional(),
});

const exportQuery = z.strictObject({ includeLearned: z.enum(["true", "false"]).optional() });

// One rule in an export file. Envelopes are validated so a bad file cannot seed an inert or match-all rule.
// A rule without `id` gets a fresh one; a re-import into the same install upserts in place.
const importRuleSchema = createSchema.extend({
  id: z.string().min(1).optional(),
});

const importSchema = z.strictObject({
  version: z.literal(RULES_EXPORT_VERSION),
  rules: z.array(importRuleSchema),
});

/** Row to API shape: parses the JSON envelopes back into objects and lifts `stage` to the top level. */
function serialize(row: Rule) {
  let triggerPayload: z.infer<typeof ruleTriggerSchema> = {
    match: "all",
    conditions: [{ field: "payee", op: "is", value: "invalid" }],
  };
  let actionPayload: z.infer<typeof ruleActionsSchema> = {
    actions: [{ type: "set_notes", value: { mode: "replace", text: "invalid" } }],
  };
  const validationErrors: string[] = [];
  try {
    const parsed = ruleTriggerSchema.safeParse(JSON.parse(row.triggerPayload));
    if (parsed.success) triggerPayload = parsed.data;
    else validationErrors.push(`trigger: ${parsed.error.issues.map((issue) => issue.message).join(", ")}`);
  } catch {
    validationErrors.push("trigger: invalid JSON");
  }
  try {
    const parsed = ruleActionsSchema.safeParse(JSON.parse(row.actionPayload));
    if (parsed.success) actionPayload = parsed.data;
    else validationErrors.push(`actions: ${parsed.error.issues.map((issue) => issue.message).join(", ")}`);
  } catch {
    validationErrors.push("actions: invalid JSON");
  }
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    stage: row.stage,
    priority: row.priority,
    triggerType: row.triggerType,
    triggerPayload,
    actionPayload,
    valid: validationErrors.length === 0,
    validationErrors,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The stored row shared by create and import; `createdAt` survives a re-import, `updatedAt` is always now. */
function buildRuleRow(
  input: z.infer<typeof createSchema>,
  opts: { id: string; createdAt: number; updatedAt: number },
) {
  return {
    id: opts.id,
    name: input.name,
    enabled: input.enabled,
    stage: input.stage,
    priority: input.priority,
    triggerType: input.triggerType,
    triggerPayload: JSON.stringify(input.triggerPayload),
    actionPayload: JSON.stringify(input.actionPayload),
    createdAt: opts.createdAt,
    updatedAt: opts.updatedAt,
  };
}

const STAGE_RANK: Record<string, number> = { pre: 0, main: 1, post: 2 };

export const rulesRouter = new Hono<AppEnv>();

rulesRouter.get("/", (c) => {
  const db = c.get("db");
  // Stage isn't a column, so order by priority in SQL then stable-sort by stage
  // in JS to get the pre → main → post, priority-asc order the engine uses.
  const rows = db.select().from(rules).orderBy(rules.priority, rules.createdAt).all();
  const out = rows
    .map(serialize)
    .sort(
      (a, b) =>
        (STAGE_RANK[a.stage] ?? 1) - (STAGE_RANK[b.stage] ?? 1) ||
        a.priority - b.priority,
    );
  return c.json({ rules: out });
});

// User rules only unless learned rules are requested: they are per-install habits.
rulesRouter.get("/export", (c) => {
  const db = c.get("db");
  const includeLearned = exportQuery.parse(c.req.query()).includeLearned === "true";
  const rows = db.select().from(rules).orderBy(rules.priority, rules.createdAt).all();
  const exported = rows
    .filter((row) => includeLearned || row.triggerType !== "learned")
    .map((row) => {
      const rule = serialize(row);
      const portable = {
        id: rule.id, name: rule.name, enabled: rule.enabled, stage: rule.stage,
        priority: rule.priority, triggerType: rule.triggerType,
        triggerPayload: rule.triggerPayload, actionPayload: rule.actionPayload,
      };
      const valid = importRuleSchema.safeParse(portable);
      if (!valid.success) throw new Error("Stored rule cannot be exported", { cause: valid.error });
      return valid.data;
    });
  return c.json({ version: RULES_EXPORT_VERSION, rules: exported });
});

// Each rule's envelopes are validated; a rule with an id upserts in place, one without gets a fresh id.
rulesRouter.post("/import", async (c) => {
  const db = c.get("db");
  const body = importSchema.parse(await readJson(c));
  const imported: ReturnType<typeof serialize>[] = [];
  for (const item of body.rules) {
    const id = item.id ?? newId();
    const existing = db.select().from(rules).where(eq(rules.id, id)).get();
    const at = nowMs();
    const row = buildRuleRow(item, { id, createdAt: existing?.createdAt ?? at, updatedAt: at });
    if (existing) {
      db.update(rules).set(row).where(eq(rules.id, id)).run();
    } else {
      db.insert(rules).values(row).run();
    }
    imported.push(serialize(row));
  }
  return c.json({ imported: imported.length, rules: imported });
});

rulesRouter.post("/", async (c) => {
  const db = c.get("db");
  const body = createSchema.parse(await readJson(c));
  const id = newId();
  const at = nowMs();
  const row = buildRuleRow(body, { id, createdAt: at, updatedAt: at });
  db.insert(rules).values(row).run();
  return createdJson(c, `/api/v1/rules/${row.id}`, { rule: serialize(row) });
});

rulesRouter.patch("/:id", async (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const body = patchSchema.parse(await readJson(c));
  const existing = db.select().from(rules).where(eq(rules.id, id)).get();
  if (!existing) return jsonError(c, 404, "not_found", "Not found");
  const next = {
    ...existing,
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
    ...(body.stage !== undefined ? { stage: body.stage } : {}),
    ...(body.priority !== undefined ? { priority: body.priority } : {}),
    ...(body.triggerType !== undefined ? { triggerType: body.triggerType } : {}),
    ...(body.triggerPayload !== undefined
      ? { triggerPayload: JSON.stringify(body.triggerPayload) }
      : {}),
    ...(body.actionPayload !== undefined
      ? { actionPayload: JSON.stringify(body.actionPayload) }
      : {}),
    updatedAt: nowMs(),
  };
  db.update(rules).set(next).where(eq(rules.id, id)).run();
  return c.json({ rule: serialize(next) });
});

rulesRouter.delete("/:id", (c) => {
  const db = c.get("db");
  const id = c.req.param("id");
  const existing = db.select().from(rules).where(eq(rules.id, id)).get();
  if (!existing) return jsonError(c, 404, "not_found", "Not found");
  db.delete(rules).where(eq(rules.id, id)).run();
  return c.body(null, 204);
});

const ruleResponse = z.object({
  id: z.string(), name: z.string(), enabled: z.boolean(), stage: z.enum(["pre", "main", "post"]),
  priority: z.number().int(), triggerType: z.enum(["user", "learned"]),
  triggerPayload: ruleTriggerSchema, actionPayload: ruleActionsSchema,
}).loose();
registerContracts("/api/v1/rules", {
  "GET /": { responses: { 200: z.object({ rules: z.array(ruleResponse) }) } },
  "GET /export": { query: exportQuery, responses: { 200: z.object({ version: z.literal(1), rules: z.array(importRuleSchema) }) } },
  "POST /import": { body: importSchema, responses: { 200: z.object({ imported: z.number().int(), rules: z.array(ruleResponse) }) } },
  "POST /": { body: createSchema, responses: { 201: z.object({ rule: ruleResponse }) } },
  "PATCH /:id": { body: patchSchema, responses: { 200: z.object({ rule: ruleResponse }) } },
  "DELETE /:id": { responses: { 204: z.void() } },
});
