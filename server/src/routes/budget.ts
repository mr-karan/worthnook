import { monthContaining } from "../month.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { AUTO_ASSIGN_STRATEGIES, applyAutoAssign, previewAutoAssign } from "../repos/auto_assign.ts";
import { assignBudget, computeBudgetPlan, moveBudget } from "../repos/budget.ts";
import { clearCategoryTarget, setCategoryTarget } from "../repos/budget_targets.ts";
import { todayInTimezone } from "../time.ts";
import { monthField, queryParam, readJson, registerContracts, ymdField } from "./_fields.ts";
import { budgetPlanResponse } from "./_responses.ts";
import { jsonError } from "../errors.ts";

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
  const today = todayInTimezone(c.get("config").timezone);
  const month = requested ?? monthContaining(today, salaryDay(c.get("db")));
  return c.json(computeBudgetPlan(db, month, today));
});

budgetRouter.post("/assign", async (c) => {
  const db = c.get("db");
  const { categoryId, month, assignedCents } = assignSchema.parse(
    await readJson(c),
  );
  assignBudget(db, { categoryId, month, assignedCents });
  return c.json(computeBudgetPlan(db, month, todayInTimezone(c.get("config").timezone)));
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
    return jsonError(c, 400, "invalid_move", "fromCategoryId and toCategoryId must differ");
  }
  moveBudget(db, { month, fromCategoryId, toCategoryId, amountCents });
  return c.json(computeBudgetPlan(db, month, todayInTimezone(c.get("config").timezone)));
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
]).meta({ id: "CategoryTarget" });
const targetBody = z.strictObject({ month: monthField, target: targetSchema });
const targetDeleteQuery = z.strictObject({ month: monthField });

budgetRouter.put("/targets/:categoryId", async (c) => {
  const db = c.get("db");
  const { month, target } = targetBody.parse(await readJson(c));
  setCategoryTarget(db, c.req.param("categoryId"), target);
  return c.json(computeBudgetPlan(db, month, todayInTimezone(c.get("config").timezone)));
});

budgetRouter.delete("/targets/:categoryId", (c) => {
  const db = c.get("db");
  const { month } = targetDeleteQuery.parse(c.req.query());
  clearCategoryTarget(db, c.req.param("categoryId"));
  return c.json(computeBudgetPlan(db, month, todayInTimezone(c.get("config").timezone)));
});

const strategyField = z.enum(AUTO_ASSIGN_STRATEGIES);
const autoAssignQuery = z.strictObject({
  month: monthField,
  categoryId: queryParam("Preview for this one category instead of the whole plan."),
});
const autoAssignBody = z.strictObject({
  month: monthField,
  strategy: strategyField,
  categoryIds: z.array(z.string().min(1)).min(1).optional(),
});
const autoAssignResponse = budgetPlanResponse.extend({
  changes: z.array(z.object({
    categoryId: z.string(), previousAssignedCents: z.number().int(), assignedCents: z.number().int(),
  })).describe("Each assignment the command changed, with its value before and after, in plan order. Assigning each previousAssignedCents back undoes the command."),
}).meta({ id: "AutoAssignResult" });
const autoAssignPreviewResponse = z.object({
  strategies: z.array(z.object({ strategy: strategyField, deltaCents: z.number().int() })),
}).meta({ id: "AutoAssignPreview" });

budgetRouter.get("/auto-assign", (c) => {
  const db = c.get("db");
  const { month, categoryId } = autoAssignQuery.parse(c.req.query());
  const today = todayInTimezone(c.get("config").timezone);
  const strategies = previewAutoAssign(db, { month, today, categoryIds: categoryId === undefined ? undefined : [categoryId] });
  return c.json({ strategies });
});

budgetRouter.post("/auto-assign", async (c) => {
  const db = c.get("db");
  const { month, strategy, categoryIds } = autoAssignBody.parse(await readJson(c));
  const today = todayInTimezone(c.get("config").timezone);
  const changes = applyAutoAssign(db, { month, today, strategy, categoryIds });
  return c.json({ ...computeBudgetPlan(db, month, today), changes });
});

registerContracts("/api/v1/budget", {
  "GET /plan": { summary: "Read the envelope plan for a month", query: planQuery,
    description: "Returns the server's complete budget figures for the month, including Ready-to-Assign, category activity and available balances. The household's date determines elapsed days and upcoming charges.",
    responses: { 200: budgetPlanResponse } },
  "POST /assign": { summary: "Set a category's monthly assignment", body: assignSchema,
    description: "Sets the assigned minor-unit amount for one category and month, then returns the refreshed plan.",
    responses: { 200: budgetPlanResponse } },
  "POST /move": { summary: "Move assigned money between categories", body: moveSchema,
    description: "Moves a positive minor-unit amount between two categories, or from Ready-to-Assign when fromCategoryId is null. Returns the refreshed plan.",
    responses: { 200: budgetPlanResponse } },
  "PUT /targets/:categoryId": { summary: "Set a category's target", body: targetBody,
    description: "Creates or replaces the category's one funding target, then returns the plan for `month`. A target never moves money; it changes what the plan reports as needed. Income categories have no targets (404).",
    responses: { 200: budgetPlanResponse } },
  "DELETE /targets/:categoryId": { summary: "Remove a category's target", query: targetDeleteQuery,
    description: "Removes the category's target, if it has one, then returns the plan for `month`.",
    responses: { 200: budgetPlanResponse } },
  "GET /auto-assign": { summary: "Preview Auto-Assign strategies", query: autoAssignQuery,
    description: "Returns, for each strategy, the signed change it would make to the month's total assignment. Nothing is written.",
    responses: { 200: autoAssignPreviewResponse } },
  "POST /auto-assign": { summary: "Apply an Auto-Assign strategy", body: autoAssignBody,
    description: "Applies one strategy to every category, or to `categoryIds`, in one command, then returns the refreshed plan. `underfunded` assigns each target's remaining need in plan order and never assigns more than Ready to Assign. `changes` lists every assignment it changed.",
    responses: { 200: autoAssignResponse } },
});
