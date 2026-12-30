import { createHash } from "node:crypto";

import { desc, eq, lt } from "drizzle-orm";
import type { Context, Hono } from "hono";
import { z, ZodError, ZodRealError } from "zod";

import type { AppEnv } from "../app.ts";
import { changes } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { describeRow, type RowChange } from "../ledger/journal.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { undoChange, undoneChanges } from "../ledger/undo.ts";
import { monthContaining } from "../month.ts";
import { computeBudgetPlan } from "../repos/budget.ts";
import { checkCommand, ledgerOperation, recordChange, recordCommand } from "../repos/command.ts";
import { monthField } from "./_fields.ts";
import { isQuery, type Operation, operation, operations, toolInput } from "./operation.ts";

const steps = z.array(z.strictObject({
  tool: z.string().describe("Any tool that writes the ledger, such as assign_budget"),
  args: z.record(z.string(), z.unknown()).default({}).describe("Exactly what that tool takes. Use \"$name\" for the ID of an earlier step's new row."),
  as: z.string().regex(/^[a-z][a-z0-9_]*$/).optional().describe("Name this step's new row, for later steps"),
})).min(1).max(200);
const month = monthField.optional().describe("Month to report totals for. Defaults to the current one.");
const previewBody = z.strictObject({ month, steps });
const makeBody = z.strictObject({ requestId: z.uuid().describe("New UUID. Reuse it only to retry the same change."), month, steps });
const undoBody = z.strictObject({ id: z.number().int().positive() });
export const listQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.coerce.number().int().optional().describe("Return changes older than this ID"),
});

/** Carries a preview's result out of the transaction it rolls back. */
class Preview<T> { constructor(readonly result: T) {} }

/** Added and deleted rows that others hang from. The entries a deleted category leaves behind say less than the category. */
const OWNERS = ["accounts", "category_groups", "categories", "recurrences"];
const rank = ({ table, before, after }: RowChange) => before && after || !OWNERS.includes(table) ? OWNERS.length : OWNERS.indexOf(table);

/** How many rows changed in each table, and the first few in full. */
function summary(rows: RowChange[], shown = 5) {
  const rowCounts: Record<string, number> = {};
  for (const { table } of rows) rowCounts[table] = (rowCounts[table] ?? 0) + 1;
  return { rowCounts, rows: rows.toSorted((a, b) => rank(a) - rank(b)).slice(0, shown).map(describeRow) };
}

/** One saved change as a list shows it. */
export function listed({ requestId: _, requestHash: __, accessId, rows, ...change }: typeof changes.$inferSelect) {
  return { ...change, ...(accessId && { accessId }), ...summary(rows) };
}

export function mountChanges(app: Hono<AppEnv>) {
  let writes: Map<string, Operation> | undefined;
  const writable = () => writes ??= new Map(operations(app).filter(op => op.method !== "GET" &&
    !/^\/api\/v1\/(ai|auth|tokens|changes|expenses)\b/.test(op.path) && !/^\/api\/v1\/budget\/(preview|compare)$/.test(op.path)).map(op => [op.name, op]));

  function run(c: Context<AppEnv>, input: z.output<typeof previewBody>) {
    const db = c.get("db");
    const today = householdToday(db);
    const totals = () => {
      const plan = computeBudgetPlan(db, input.month ?? monthContaining(today, salaryDay(db)), today);
      return { month: plan.month, readyToAssign: plan.readyToAssign, underfundedCents: plan.underfundedCents };
    };
    const before = totals();
    const ids: Record<string, string> = {};
    input.steps.forEach((step, index) => {
      const op = writable().get(step.tool);
      if (!op) throw new DomainError(`Step ${index + 1}: ${step.tool} does not write the ledger.`, 400, "unknown_step");
      try {
        const args = toolInput(op).parse(resolve(step.args, ids)) as Record<string, unknown>;
        const { [op.param ?? ""]: _, ...query } = args;
        const context = { get: (key: "db") => c.get(key), json: (data: unknown) => data, req: { param: (key: string) => args[key] } };
        const data = op.handle(context as never, (op.schema && (isQuery(op.method) ? op.schema.parse(query) : args.body)) as never);
        if (step.as) ids[step.as] = (Object.values(data)[0] as { id: string }).id;
      } catch (error) {
        if (error instanceof ZodError) {
          // Hono only passes on what extends Error, and ZodError does not.
          throw new ZodRealError(error.issues.map(issue => ({ ...issue, path: ["steps", index, "args", ...issue.path] })));
        }
        if (error instanceof DomainError) throw new DomainError(`Step ${index + 1} (${step.tool}): ${error.message}`, error.status, error.code, { ...error.details, step: index + 1 });
        throw error;
      }
    });
    return { ids, before, after: totals() };
  }

  operation(app, "POST", "/api/v1/changes/preview", "preview_changes",
    "Try a list of ledger writes and see the rows and totals they would change. Nothing is saved.", previewBody, (c, input) => {
      const db = c.get("db");
      try {
        return recordCommand(db, tx => {
          const result = run(c, input);
          throw new Preview({ ...result, ...summary(checkCommand(tx), 100) });
        });
      } catch (error) {
        if (error instanceof Preview) return c.json(error.result);
        throw error;
      }
    });

  operation(app, "POST", "/api/v1/changes", "make_changes",
    "Save up to 200 ledger writes together. All are saved or none are. Preview first, then undo with undo_change.", makeBody, (c, input) => {
      const db = c.get("db");
      const requestHash = createHash("sha256").update(JSON.stringify([input.month, input.steps])).digest("hex");
      const read = () => db.select().from(changes).where(eq(changes.requestId, input.requestId)).get();
      const saved = read();
      if (saved) {
        if (saved.requestHash !== requestHash) throw new DomainError("This ID saved a different change. Use a new UUID.", 409, "change_id_conflict");
        return c.json({ id: saved.id, repeated: true, ...summary(saved.rows) });
      }
      const result = ledgerOperation.run({ ...ledgerOperation.getStore()!, change: { requestId: input.requestId, requestHash } }, () => recordCommand(db, () => run(c, input)));
      const made = read();
      return c.json({ id: made?.id ?? null, repeated: false, ...result, ...summary(made?.rows ?? []) });
    });

  operation(app, "GET", "/api/v1/changes", "list_changes",
    "List saved changes, newest first, with who made each, how many rows it touched, the first five before and after, and whether it is undone.", listQuery, (c, { limit, before }) => {
      const db = c.get("db");
      const undone = undoneChanges(db);
      return c.json({ changes: db.select().from(changes).where(before === undefined ? undefined : lt(changes.id, before))
        .orderBy(desc(changes.id)).limit(limit).all().map(change => ({ ...listed(change), undone: undone.has(change.id) })) });
    });

  operation(app, "POST", "/api/v1/changes/undo", "undo_change",
    "Put back everything one change did. Refuses if later changes touched the same data. Undo an undo to redo it.", undoBody, (c, { id }) => {
      const db = c.get("db");
      const change = db.select().from(changes).where(eq(changes.id, id)).get();
      if (!change) throw new DomainError("Change not found", 404, "change_not_found");
      const { changeId } = ledgerOperation.run({ ...ledgerOperation.getStore()!, change: { undoes: change.id } }, () => recordChange(db, tx => {
        undoChange(tx, change);
      }));
      if (changeId === null) throw new DomainError("Nothing from this change is left to undo.", 409, "nothing_to_undo");
      const undo = db.select().from(changes).where(eq(changes.id, changeId)).get()!;
      return c.json({ id: undo.id, undoes: change.id, ...summary(undo.rows) });
    });
}

function resolve(value: unknown, ids: Record<string, string>): unknown {
  if (typeof value === "string" && value.startsWith("$") && Object.hasOwn(ids, value.slice(1))) return ids[value.slice(1)];
  if (Array.isArray(value)) return value.map(item => resolve(item, ids));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item, ids)]));
  return value;
}
