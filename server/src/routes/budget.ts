import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { planAndBills } from "../bills/summary.ts";
import { ACCOUNT_KINDS, accounts, budgets, categoryGroups } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday, readSettings, salaryDay } from "../ledger/settings.ts";
import { lastChangedBy } from "../ledger/stale.ts";
import { applyInput, compareInput, comparisonResult, planPreview, previewInput } from "../planning.ts";
import { applyPlan, assignmentUndo, planningState, comparePlans, previewPlan } from "../repos/planning.ts";
import { monthContaining } from "../month.ts";
import { AUTO_ASSIGN_STRATEGIES, applyAutoAssign, previewAutoAssign } from "../repos/auto_assign.ts";
import { assignBudget, type BudgetPlan, computeBudgetPlan, moveBudget } from "../repos/budget.ts";
import { recordCommand } from "../repos/command.ts";
import { clearCategoryTarget, setCategoryTarget, setCategoryTargets } from "../repos/budget_targets.ts";
import { monthField, ymdField } from "./_fields.ts";
import { operation } from "./operation.ts";

const planQuery = z.strictObject({ month: monthField.optional() });

/** What an agent needs after a change: the categories it touched and the month's totals. */
const changedCategories = (ids: (args: any) => (string | null)[]) => (data: unknown, args: Record<string, unknown>) => {
  const { month, readyToAssign, targetsNeededCents, underfundedCents, groups } = data as BudgetPlan;
  const changed = new Set(ids(args));
  return { month, readyToAssign, targetsNeededCents, underfundedCents, categories: groups.flatMap(group => group.categories)
    .filter(row => changed.has(row.categoryId))
    .map(({ categoryId, categoryName, assignedCents, activityCents, availableCents, target, laterTargets, targetProgress, status }) =>
      ({ categoryId, categoryName, assignedCents, activityCents, availableCents, target, laterTargets, targetProgress, status })) };
};

const assignSchema = z.strictObject({
  categoryId: z.string().min(1),
  month: monthField,
  assignedCents: z.number().int(),
  expectedAssignedCents: z.int().optional()
    .describe("The amount assigned when you read it. If it has changed since, nothing is saved and the 409 returns the amount now. Without it, your amount replaces whatever is there."),
});

export const budgetRouter = new Hono<AppEnv>();

operation(budgetRouter, "POST", "/preview", "preview_plan",
  "Try payday, a purchase, covering a shortfall or a set of assignments without writing. Give the owner reviewPath. Only use apply_plan after approval.",
  previewInput, (c, input) => c.json(previewPlan(c.get("db"), input)), { output: planPreview });

operation(budgetRouter, "POST", "/compare", "compare_plans",
  "Compare two or three named options against the same budget without writing. Share reviewPath for a side-by-side choice. Only apply the selected preview after approval.",
  compareInput, (c, input) => c.json(comparePlans(c.get("db"), input)), { output: comparisonResult });

operation(budgetRouter, "POST", "/apply", "apply_plan",
  "Apply the exact reviewed assignments after owner confirmation. Pass the original month, scenario and preview revision. Never books a purchase. Returns a revision-bound undo.",
  applyInput, (c, input) => c.json(applyPlan(c.get("db"), input)));

const identity = { id: z.string(), name: z.string() };
const snapshot = z.strictObject({
  today: ymdField, month: monthField, currencyCode: z.string(), minorDigits: z.int(),
  period: z.strictObject({ startDate: ymdField, endDate: ymdField, elapsedDays: z.int(), totalDays: z.int() }),
  readyToAssign: z.int().describe("Unassigned money in minor units. Category balances are separate."),
  accounts: z.array(z.strictObject({ ...identity, kind: z.enum(ACCOUNT_KINDS) })),
  categories: z.array(z.strictObject({
    ...identity, group: z.string(), isInvesting: z.boolean(), availableCents: z.int(), assignedCents: z.int(), isCreditCardPayment: z.boolean(),
  })),
  unpaidCents: z.int().nonnegative(),
  bills: z.array(z.strictObject({
    ...identity, accountId: z.string(), categoryId: z.string().nullable(), dueDate: ymdField,
    amountCents: z.int().positive().describe("Amount due, as a positive cost."),
    shortCents: z.int().nonnegative(), canMarkPaid: z.boolean(),
  })),
});

operation(budgetRouter, "GET", "/snapshot", "budget_snapshot",
  "Start here. Get currency, dates, account IDs, available money by category and unpaid bills without transaction history.", planQuery, (c, input) => {
  const db = c.get("db");
  const { currencyCode, minorDigits, salaryDay } = readSettings(db);
  const today = householdToday(db);
  const month = input.month ?? monthContaining(today, salaryDay);
  const { budget, bills } = planAndBills(db, month, today);
  const investing = new Set(db.select({ id: categoryGroups.id }).from(categoryGroups)
    .where(eq(categoryGroups.isInvesting, true)).all().map(group => group.id));
  return c.json({
    today, month, currencyCode, minorDigits, period: budget.period, readyToAssign: budget.readyToAssign,
    accounts: db.select({ id: accounts.id, name: accounts.name, kind: accounts.kind }).from(accounts)
      .where(eq(accounts.archived, false)).orderBy(accounts.sortOrder, accounts.createdAt).all(),
    categories: budget.groups.flatMap(group => group.categories.filter(row => !row.tucked).map(row => ({
      id: row.categoryId, name: row.categoryName, group: group.groupName, isInvesting: investing.has(group.groupId),
      availableCents: row.availableCents,
      assignedCents: row.assignedCents, isCreditCardPayment: row.isCreditCardPayment,
    }))),
    unpaidCents: bills.totals.unpaidCents,
    bills: [...bills.dueSoon, ...bills.upcoming].map(({ bill, dueDate, amountCents, shortCents, canMarkPaid }) =>
      ({ id: bill.id, name: bill.name, categoryId: bill.categoryId, accountId: bill.accountId,
        dueDate, amountCents, shortCents, canMarkPaid })),
  } satisfies z.output<typeof snapshot>);
}, { output: snapshot });

operation(budgetRouter, "GET", "/plan", "budget_plan",
  "Read assigned, spent and available amounts by category and money ready to assign.", planQuery, (c, { month: requested }) => {
  const db = c.get("db");
  const today = householdToday(db);
  const month = requested ?? monthContaining(today, salaryDay(db));
  return c.json(computeBudgetPlan(db, month, today));
});

operation(budgetRouter, "POST", "/assign", "assign_budget",
  "Set the total assigned to a category for the month in minor units. This replaces the previous amount.", assignSchema, (c, { categoryId, month, assignedCents, expectedAssignedCents }) => {
  const db = c.get("db");
  recordCommand(db, (tx) => {
    if (expectedAssignedCents !== undefined) {
      const now = tx.select({ cents: budgets.assignedCents }).from(budgets)
        .where(and(eq(budgets.categoryId, categoryId), eq(budgets.month, month))).get()?.cents ?? 0;
      if (now !== expectedAssignedCents) {
        throw new DomainError("This amount was changed while you were editing it. Nothing was saved.", 409, "assignment_changed",
          { assignedCents: now, ...!c.get("app") && { changedBy: lastChangedBy(tx, "budgets", { categoryId, month }) } });
      }
    }
    assignBudget(db, { categoryId, month, assignedCents });
  });
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
}, { agentReply: changedCategories(({ body }) => [body.categoryId]) });

// `fromCategoryId === null` pulls from Ready to Assign, so only the destination row is written.
const moveSchema = z.strictObject({
  month: monthField,
  fromCategoryId: z.string().min(1).nullable(),
  toCategoryId: z.string().min(1),
  amountCents: z.number().int().positive(),
});

operation(budgetRouter, "POST", "/move", "move_budget",
  "Move positive minor units to a category. A null source uses Ready to Assign.", moveSchema, (c, { month, fromCategoryId, toCategoryId, amountCents }) => {
  const db = c.get("db");
  if (fromCategoryId !== null && fromCategoryId === toCategoryId) {
    throw new DomainError("fromCategoryId and toCategoryId must differ", 400, "invalid_move");
  }
  moveBudget(db, { month, fromCategoryId, toCategoryId, amountCents });
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
}, { agentReply: changedCategories(({ body }) => [body.fromCategoryId, body.toCategoryId]) });

const amountField = z.number().int().positive();
const behaviorField = z.enum(["set_aside", "refill"]);
const targetMonths = {
  startMonth: monthField.optional().describe("First month it applies to. Omit it to cover all earlier months too."),
  endMonth: monthField.optional().describe("Last month it applies to. The target it replaced resumes after it. Omit it for no end."),
};
export const targetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("monthly"), behavior: behaviorField, amountCents: amountField,
    dueDay: z.number().int().min(1).max(31).nullable(), ...targetMonths,
  }),
  z.strictObject({
    kind: z.literal("weekly"), behavior: behaviorField, amountCents: amountField,
    weekday: z.number().int().min(0).max(6), ...targetMonths,
  }),
  z.strictObject({
    kind: z.literal("by_date"), countPurchases: z.boolean().optional(), amountCents: amountField, dueDate: ymdField,
    repeatMonths: z.number().int().min(1).max(120).nullable(), ...targetMonths,
  }),
]);
const planMonth = monthField.describe("The month whose figures come back. It does not limit the target: use startMonth and endMonth for that.");
const targetBody = z.strictObject({ month: planMonth, target: targetSchema });
const targetsBody = z.strictObject({
  month: planMonth,
  targets: z.array(z.strictObject({ categoryId: z.string().min(1), target: targetSchema })).min(1).max(200)
    .refine(rows => new Set(rows.map(row => row.categoryId)).size === rows.length, "Set each category once."),
});
const targetDeleteQuery = z.strictObject({ month: planMonth, ...targetMonths });

operation(budgetRouter, "PUT", "/targets/:categoryId", "set_target",
  "Set a weekly, monthly or date-based goal for a category, from startMonth through endMonth. Other months keep the goal they had. Without either it replaces the goal in every month. On a card's payment category it pays off the card: by_date spreads what is still owed over the months left, whatever amountCents says, and monthly or weekly asks for amountCents until nothing is owed.", targetBody, (c, { month, target }) => {
  const db = c.get("db");
  setCategoryTarget(db, c.req.param("categoryId"), target);
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
}, { agentReply: changedCategories(({ categoryId }) => [categoryId]) });

operation(budgetRouter, "PUT", "/targets", "set_targets",
  "Set goals on up to 200 categories together after the owner approves the list. All are saved or none are.", targetsBody, (c, { month, targets }) => {
  const db = c.get("db");
  setCategoryTargets(db, targets);
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
}, { agentReply: changedCategories(({ body }) => body.targets.map((row: { categoryId: string }) => row.categoryId)) });

operation(budgetRouter, "DELETE", "/targets/:categoryId", "clear_target",
  "Remove a category goal and return the updated plan. Without startMonth or endMonth it removes the goal from every month.", targetDeleteQuery, (c, { month, ...months }) => {
  const db = c.get("db");
  clearCategoryTarget(db, c.req.param("categoryId"), months);
  return c.json(computeBudgetPlan(db, month, householdToday(db)));
}, { agentReply: changedCategories(({ categoryId }) => [categoryId]) });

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
operation(budgetRouter, "GET", "/auto-assign", "preview_auto_assign",
  "Preview funding strategies for the month without assigning money.", autoAssignQuery, (c, { month, categoryId }) => {
  const db = c.get("db");
  const today = householdToday(db);
  const strategies = previewAutoAssign(db, { month, today, categoryIds: categoryId === undefined ? undefined : [categoryId] });
  return c.json({ strategies });
});

operation(budgetRouter, "POST", "/auto-assign", "auto_assign",
  "Apply a funding strategy after preview_auto_assign.", autoAssignBody, (c, { month, strategy, categoryIds }) => {
  const db = c.get("db");
  const today = householdToday(db);
  return c.json(recordCommand(db, () => {
    const changes = applyAutoAssign(db, { month, today, strategy, categoryIds });
    if (changes.length > 500) throw new DomainError("Choose at most 500 categories.", 400, "too_many_changes");
    const next = planningState(db, month);
    return { ...next.plan, changes, undo: changes.length ? assignmentUndo(next, changes) : null };
  }));
});
