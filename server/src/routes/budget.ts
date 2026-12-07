import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { monthContaining } from "../month.ts";
import { AUTO_ASSIGN_STRATEGIES, applyAutoAssign, previewAutoAssign } from "../repos/auto_assign.ts";
import { assignBudget, computeBudgetPlan, moveBudget } from "../repos/budget.ts";
import { clearCategoryTarget, setCategoryTarget } from "../repos/budget_targets.ts";
import { monthField, readJson, ymdField } from "./_fields.ts";

const planQuery = z.strictObject({ month: monthField.optional() });

const assignSchema = z.strictObject({
  categoryId: z.string().min(1),
  month: monthField,
  assignedCents: z.number().int(),
});

export const budgetRouter = new Hono<AppEnv>();

budgetRouter.get("/plan", (c) => {
  const db = c.get("db");
  const { month: requested } = planQuery.parse(c.req.query());
  const today = householdToday(db);
  const month = requested ?? monthContaining(today, salaryDay(db));
  return c.json(computeBudgetPlan(db, month, today));
});

budgetRouter.post("/assign", async (c) => {
  const db = c.get("db");
  const { categoryId, month, assignedCents } = assignSchema.parse(
    await readJson(c),
  );
  assignBudget(db, { categoryId, month, assignedCents });
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
});

// `fromCategoryId === null` pulls from Ready to Assign, so only the destination row is written.
const moveSchema = z.strictObject({
  month: monthField,
  fromCategoryId: z.string().min(1).nullable(),
  toCategoryId: z.string().min(1),
  amountCents: z.number().int().positive(),
});

budgetRouter.post("/move", async (c) => {
  const db = c.get("db");
  const { month, fromCategoryId, toCategoryId, amountCents } = moveSchema.parse(
    await readJson(c),
  );
  if (fromCategoryId !== null && fromCategoryId === toCategoryId) {
    throw new DomainError("fromCategoryId and toCategoryId must differ", 400, "invalid_move");
  }
  moveBudget(db, { month, fromCategoryId, toCategoryId, amountCents });
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
});

const amountField = z.number().int().positive();
const behaviorField = z.enum(["set_aside", "refill"]);
const targetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("monthly"), behavior: behaviorField, amountCents: amountField,
    dueDay: z.number().int().min(1).max(31).nullable(),
  }),
  z.strictObject({
    kind: z.literal("weekly"), behavior: behaviorField, amountCents: amountField,
    weekday: z.number().int().min(0).max(6),
  }),
  z.strictObject({
    kind: z.literal("by_date"), amountCents: amountField, dueDate: ymdField,
    repeatMonths: z.number().int().min(1).max(120).nullable(),
  }),
]);
const targetBody = z.strictObject({ month: monthField, target: targetSchema });
const targetDeleteQuery = z.strictObject({ month: monthField });

budgetRouter.put("/targets/:categoryId", async (c) => {
  const db = c.get("db");
  const { month, target } = targetBody.parse(await readJson(c));
  setCategoryTarget(db, c.req.param("categoryId"), target);
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
});

budgetRouter.delete("/targets/:categoryId", (c) => {
  const db = c.get("db");
  const { month } = targetDeleteQuery.parse(c.req.query());
  clearCategoryTarget(db, c.req.param("categoryId"));
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
});

const strategyField = z.enum(AUTO_ASSIGN_STRATEGIES);
const autoAssignQuery = z.strictObject({
  month: monthField,
  categoryId: z.string().min(1).optional(),
});
const autoAssignBody = z.strictObject({
  month: monthField,
  strategy: strategyField,
  categoryIds: z.array(z.string().min(1)).min(1).optional(),
});
budgetRouter.get("/auto-assign", (c) => {
  const db = c.get("db");
  const { month, categoryId } = autoAssignQuery.parse(c.req.query());
  const today = householdToday(db);
  const strategies = previewAutoAssign(db, { month, today, categoryIds: categoryId === undefined ? undefined : [categoryId] });
  return c.json({ strategies });
});

budgetRouter.post("/auto-assign", async (c) => {
  const db = c.get("db");
  const { month, strategy, categoryIds } = autoAssignBody.parse(await readJson(c));
  const today = householdToday(db);
  const changes = applyAutoAssign(db, { month, today, strategy, categoryIds });
  return c.json({ ...computeBudgetPlan(db, month, today), changes });
});
