import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { monthContaining } from "../month.ts";
import { computeBudgetPlan } from "../repos/budget.ts";
import { applySweep, listGoals, previewSweep } from "../repos/budget_goals.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { todayInTimezone } from "../time.ts";
import { monthField, readJson, registerContracts } from "./_fields.ts";
import { budgetPlanResponse } from "./_responses.ts";

const money = z.number().int();

const goalsQuery = z.strictObject({ month: monthField.optional() });
const goalsResponse = z.object({
  month: z.string(),
  goals: z.array(z.object({
    categoryId: z.string(), categoryName: z.string(), groupName: z.string(),
    goalCents: money.describe("The balance the by_date target saves toward."),
    savedCents: money.describe("The envelope's Available this month. Negative when the goal was spent from."),
    remainingCents: money.describe("goalCents minus savedCents, never negative."),
    dueDate: z.string().describe("The target's due date for this month's cycle."),
    assignedCents: money,
    neededCents: money.describe("This month's share of the balance still to save, as on the plan."),
    toGoCents: money.describe("neededCents minus this month's assignment, never negative."),
    status: z.enum(["reached", "on_track", "behind", "overdue"]),
  }).meta({ id: "Goal" })),
}).meta({ id: "Goals" });

const sweepMove = z.object({ categoryId: z.string(), categoryName: z.string(), amountCents: money })
  .meta({ id: "SweepMove" });
const sweepQuery = z.strictObject({ month: monthField, toCategoryId: z.string().min(1) });
const sweepBody = z.strictObject({
  month: monthField,
  toCategoryId: z.string().min(1),
  categoryIds: z.array(z.string().min(1)).min(1).optional(),
});
const sweepPreviewResponse = z.object({
  month: z.string(), toCategoryId: z.string(), moves: z.array(sweepMove), totalCents: money,
}).meta({ id: "SweepPreview" });
const sweepResponse = budgetPlanResponse.extend({
  moves: z.array(sweepMove).describe("Each leftover the command moved into the goal, in plan order."),
  changes: z.array(z.object({
    categoryId: z.string(), previousAssignedCents: money, assignedCents: money,
  })).describe("Each assignment the command changed, the goal last. Assigning each previousAssignedCents back undoes the sweep."),
}).meta({ id: "SweepResult" });

export const budgetGoalsRouter = new Hono<AppEnv>();

budgetGoalsRouter.get("/goals", (c) => {
  const db = c.get("db");
  const { month: requested } = goalsQuery.parse(c.req.query());
  const today = todayInTimezone(c.get("config").timezone);
  const month = requested ?? monthContaining(today, salaryDay(db));
  return c.json({ month, goals: listGoals(computeBudgetPlan(db, month, today)) });
});

budgetGoalsRouter.get("/sweep", (c) => {
  const { month, toCategoryId } = sweepQuery.parse(c.req.query());
  const today = todayInTimezone(c.get("config").timezone);
  const moves = previewSweep(c.get("db"), { month, today, toCategoryId });
  return c.json({ month, toCategoryId, moves, totalCents: moves.reduce((sum, m) => sum + m.amountCents, 0) });
});

budgetGoalsRouter.post("/sweep", async (c) => {
  const db = c.get("db");
  const { month, toCategoryId, categoryIds } = sweepBody.parse(await readJson(c));
  const today = todayInTimezone(c.get("config").timezone);
  const { moves, changes } = applySweep(db, { month, today, toCategoryId, categoryIds });
  return c.json({ ...computeBudgetPlan(db, month, today), moves, changes });
});

registerContracts("/api/v1/budget", {
  "GET /goals": { summary: "List savings goals", query: goalsQuery,
    description: "Returns every envelope with a by_date target, in plan order, with its balance, the month's need and a status. Nothing is written.",
    responses: { 200: goalsResponse } },
  "GET /sweep": { summary: "Preview a month-end sweep", query: sweepQuery,
    description: "Returns each move a sweep into the goal would make: every positive Available, except card payment envelopes and other goals. Nothing is written. A destination without a by_date target is a 422 `not_a_goal`.",
    responses: { 200: sweepPreviewResponse } },
  "POST /sweep": { summary: "Sweep leftovers into a goal", body: sweepBody,
    description: "Moves each leftover the preview lists, or only those in `categoryIds`, into the goal in one command, then returns the refreshed plan. Ready to Assign does not change. A card payment envelope or a goal in `categoryIds` is a 422 `not_sweepable`.",
    responses: { 200: sweepResponse } },
});
