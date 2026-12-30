import { createHash } from "node:crypto";
import { and, eq, gt, isNull, lte, ne, sql } from "drizzle-orm";

import { cardPaymentsDue } from "../bills/summary.ts";
import { billLedger } from "../bills/schedule.ts";
import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { householdMonth } from "../month.ts";
import type { ApplyInput, CompareInput, Comparison, PlanChange, PlanPreview, PreviewInput } from "../planning.ts";
import { planHistory } from "./auto_assign.ts";
import { assignBudget, type BudgetCategoryPlan, CategoryNotFoundError, loadPlanInputs, owedOnCard, projectPlan } from "./budget.ts";
import { recordCommand } from "./command.ts";

type Row = BudgetCategoryPlan;
type Reason = PlanChange["reason"];

function money(value: number) {
  if (!Number.isSafeInteger(value)) throw new DomainError("Amount is outside the supported range.", 400, "invalid_amount");
  return value;
}

// Measure a change in remaining goal funding at the original planned pace.
// A fully funded goal with no remaining contribution has no defensible time estimate.
function goalEffect(row: Row, after: number, days: number, owedCents: number | undefined) {
  const pace = row.targetProgress?.neededCents;
  if (row.target?.kind !== "by_date" || !pace) return { monthlyPaceCents: null, goalDelayDays: null };
  const amountCents = owedCents ?? row.target.amountCents;
  const gap = (balance: number) => Math.max(0, amountCents - Math.max(0, balance + (row.targetProgress?.countedCents ?? 0)));
  const difference = gap(after) - gap(row.availableCents);
  const delay = Math.sign(difference) * Math.ceil(Math.abs(difference) / pace * days);
  return { monthlyPaceCents: pace, goalDelayDays: Number.isSafeInteger(delay) ? delay : null };
}

export function planningState(db: Db, month: string) {
  const today = householdToday(db);
  const period = householdMonth(today, salaryDay(db), month);
  const { open } = billLedger(db, period.endDate, today);
  const inputs = loadPlanInputs(db, month, today, open);
  const plan = projectPlan(inputs);
  const bills = open.filter(o => month === period.currentMonth || o.dueDate >= period.startDate)
    .map(({ bill, dueDate }) => ({ categoryId: bill.categoryId, amount: -bill.amountCents, dueDate, id: bill.id }));
  // A future-dated deposit in the register can affect the month's closing balance, but cannot fund payday today.
  const pending = db.select({ total: sql<number>`coalesce(sum(${transactions.amountCents}), 0)` })
    .from(transactions).innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(gt(transactions.date, today), lte(transactions.date, period.endDate), gt(transactions.amountCents, 0),
      isNull(transactions.transferGroupId), ne(accounts.kind, "credit_card"))).get()?.total ?? 0;
  const cards = month === period.currentMonth ? cardPaymentsDue(db, today, period.endDate) : [];
  let averages: Map<string, number> | undefined;
  const averageSpent = () => averages ??= planHistory(inputs).averageSpent;
  const revision = (input: PreviewInput) => createHash("sha256")
    .update(JSON.stringify([input, today, plan, bills, cards, pending,
      input.scenario.kind === "payday" ? [...averageSpent()] : null])).digest("hex");
  return { today, plan, bills, cards, pending, revision, inputs, averageSpent };
}

function propose(state: ReturnType<typeof planningState>, input: PreviewInput): PlanPreview {
  const { plan, bills, cards, pending, inputs } = state;
  const { scenario, month } = input;
  const purchaseTotalCents = scenario.kind === "purchase" ? money(scenario.amountCents * (scenario.months ?? 1)) : 0;
  const rows = plan.groups.flatMap(g => g.categories);
  const byId = new Map(rows.map(r => [r.categoryId, r]));
  function category(id: string) {
    const row = byId.get(id);
    if (!row) throw new CategoryNotFoundError(id);
    return row;
  }
  const proposed = new Map<string, number>();
  const reasons = new Map<string, Reason>();
  const warnings = new Set<string>();
  const reserved = new Map<string, number>();
  let uncategorized = 0;
  for (const { categoryId, amount } of bills) {
    if (categoryId && byId.has(categoryId)) reserved.set(categoryId, money((reserved.get(categoryId) ?? 0) + amount));
    else uncategorized = money(uncategorized + amount);
  }
  for (const card of cards) reserved.set(card.categoryId, card.amountCents);
  if (uncategorized) warnings.add("Some bills have no spending category. Their cost is held back from suggested funding.");
  if (pending) warnings.add("Future deposits are excluded from suggestions until they arrive.");
  let ready = Math.max(0, plan.readyToAssign - pending - uncategorized);
  let shortCents = 0;
  const delta = (r: Row) => (proposed.get(r.categoryId) ?? r.assignedCents) - r.assignedCents;
  function add(r: Row, amount: number, reason: Reason) {
    if (!amount) return;
    proposed.set(r.categoryId, money(r.assignedCents + delta(r) + amount));
    if (!reasons.has(r.categoryId)) reasons.set(r.categoryId, reason);
  }

  const project = () => proposed.size ? projectPlan(inputs, proposed) : plan;
  switch (scenario.kind) {
    case "payday": {
      // Fund each due date in order, including overdue weeks, before the remaining targets.
      const fund = (row: Row, need: number, reason: Reason) => {
        const amount = Math.min(ready, Math.max(0, need));
        add(row, amount, reason);
        ready -= amount;
      };
      const due = new Map<string, number>();
      for (const bill of bills) {
        const row = bill.categoryId && byId.get(bill.categoryId);
        if (!row) continue;
        const total = (due.get(row.categoryId) ?? 0) + bill.amount;
        due.set(row.categoryId, total);
        fund(row, total - row.availableCents - delta(row), "bill");
      }
      for (const r of rows) if (!r.isCreditCardPayment) fund(r, -r.availableCents - delta(r), "overspent");
      // Covering card spending already moves money into the payment envelope.
      // Reuse the rollover calculation before assigning any additional card debt.
      const payments = rows.filter(r => r.isCreditCardPayment);
      if (payments.length && ready > 0) {
        const balances = new Map(project().groups.flatMap(g => g.categories.map(r => [r.categoryId, r.availableCents] as const)));
        for (const { categoryId, amountCents } of cards) fund(category(categoryId), amountCents - balances.get(categoryId)!, "bill");
        for (const r of payments) if (!reserved.has(r.categoryId)) fund(r, -balances.get(r.categoryId)!, "overspent");
      }
      for (const r of rows) if (!r.isCreditCardPayment) fund(r, (r.targetProgress?.toGoCents ?? 0) - delta(r), "target");
      // A payoff asks for less once the steps above have covered card spending, and its bill counts toward it.
      if (payments.some(r => r.targetProgress) && ready > 0) {
        for (const r of project().groups.flatMap(g => g.categories)) if (r.isCreditCardPayment) fund(category(r.categoryId), r.targetProgress?.toGoCents ?? 0, "target");
      }
      // A target or bill is a better guide than past spending. For everything else,
      // only top up the part of a typical month that hasn't already been spent.
      for (const r of rows) {
        if (r.isCreditCardPayment || r.hidden || r.targetProgress || reserved.has(r.categoryId)) continue;
        const typical = state.averageSpent().get(r.categoryId) ?? 0;
        fund(r, typical - Math.max(0, r.spendingCents) - r.availableCents - delta(r), "average");
      }
      shortCents = Math.max(0, uncategorized - Math.max(0, plan.readyToAssign - pending));
      break;
    }
    case "assign": {
      const seen = new Set<string>();
      for (const { categoryId, assignedCents } of scenario.assignments) {
        if (seen.has(categoryId)) throw new DomainError("Set each category once.", 400, "duplicate_assignment");
        seen.add(categoryId);
        const row = category(categoryId);
        add(row, money(assignedCents - row.assignedCents), "custom");
      }
      break;
    }
    case "purchase":
    case "cover": {
      const target = category(scenario.categoryId);
      if (scenario.kind === "purchase" && target.isCreditCardPayment) {
        throw new DomainError("Choose a spending category for this purchase.", 400, "invalid_purchase");
      }
      const from = scenario.fromCategoryId;
      if (from === target.categoryId) throw new DomainError("Choose two different categories.", 400, "invalid_move");
      const held = reserved.get(target.categoryId) ?? 0;
      const need = scenario.kind === "purchase"
        ? Math.max(0, money(purchaseTotalCents + held - target.availableCents))
        : scenario.amountCents ?? Math.max(0, held - target.availableCents);
      let left = need;
      if (from == null) left -= Math.min(ready, need);
      const free = (r: Row) => r.isCreditCardPayment ? 0 : Math.max(0, r.availableCents - (reserved.get(r.categoryId) ?? 0));
      const donors = typeof from === "string" ? [category(from)] : from === null || !left ? [] :
        rows.filter(r => r !== target && !r.target && free(r) > 0).sort((a, b) => free(b) - free(a));
      for (const donor of donors) {
        if (!left) break;
        const amount = Math.min(left, free(donor));
        add(donor, -amount, "move");
        left -= amount;
      }
      add(target, need - left, "move");
      shortCents = left;
      if (left) warnings.add("There isn’t enough free money to cover this amount. Bill and card reserves are protected.");
      break;
    }
  }

  const projected = project();
  const changes: PlanChange[] = [];
  for (const group of projected.groups) for (const after of group.categories) {
    if (scenario.kind === "payday") {
      const gap = (reserved.get(after.categoryId) ?? 0) - after.availableCents;
      shortCents = money(shortCents + Math.max(0, gap, after.targetProgress?.toGoCents ?? 0));
    }
    const row = category(after.categoryId);
    const expense = scenario.kind === "purchase" && scenario.categoryId === row.categoryId ? purchaseTotalCents : 0;
    const afterCents = money(after.availableCents - expense);
    if (!expense && !delta(row) && afterCents === row.availableCents) continue;
    const floor = reserved.get(row.categoryId) ?? 0;
    if (afterCents < Math.min(floor, row.availableCents)) {
      warnings.add(floor ? `${row.categoryName} would have less money for bills.` : `${row.categoryName} would be overspent.`);
    }
    if (row.isCreditCardPayment && afterCents < row.availableCents) warnings.add(`Less money would be set aside to pay ${row.categoryName}.`);
    if (row.target && delta(row) < 0) warnings.add(`This takes money from the ${row.categoryName} goal.`);
    changes.push({
      categoryId: row.categoryId, categoryName: row.categoryName, reason: reasons.get(row.categoryId) ?? "move",
      previousAssignedCents: row.assignedCents, assignedCents: after.assignedCents,
      beforeCents: row.availableCents, afterCents,
      ...goalEffect(row, row.target?.kind === "by_date" && row.target.countPurchases ? after.availableCents : afterCents,
        plan.period.totalDays, owedOnCard(inputs, row.categoryId)),
    });
  }
  const readyAfterCents = money(projected.readyToAssign);
  const excess = Math.max(0, Math.min(pending, plan.readyToAssign) - readyAfterCents);
  if (excess) {
    shortCents = Math.max(shortCents, excess);
    warnings.add("Reduce assignments to fit the money you have today.");
  }
  const canApply = proposed.size > 0 && !excess && (!shortCents || scenario.kind === "payday");
  const reviewPath = `/app/budget?month=${month}#review=${encodeURIComponent(JSON.stringify(input))}`;
  return { month, scenario, ...(purchaseTotalCents ? { purchaseTotalCents } : {}), revision: state.revision(input), readyBeforeCents: plan.readyToAssign, readyAfterCents,
    changes, warnings: [...warnings], shortCents, canApply, reviewPath };
}

export function previewPlan(db: Db, input: PreviewInput) {
  return propose(planningState(db, input.month), input);
}

export function comparePlans(db: Db, input: CompareInput): Comparison {
  const { month } = input;
  const state = planningState(db, month);
  return {
    month,
    options: input.options.map(({ name, scenario }) => ({ name, preview: propose(state, { month, scenario }) })),
    reviewPath: `/app/budget?month=${month}#compare=${encodeURIComponent(JSON.stringify(input))}`,
  };
}

export function assignmentUndo(next: ReturnType<typeof planningState>, changes: { categoryId: string; previousAssignedCents: number }[]) {
  const undo: PreviewInput = { month: next.plan.month, scenario: { kind: "assign",
    assignments: changes.map(c => ({ categoryId: c.categoryId, assignedCents: c.previousAssignedCents })) } };
  return { ...undo, revision: next.revision(undo) };
}

export function applyPlan(db: Db, { revision, month, scenario }: ApplyInput) {
  return recordCommand(db, () => {
    const state = planningState(db, month);
    const input = { month, scenario };
    if (revision !== state.revision(input)) {
      throw new DomainError("Your plan changed. Review the latest amounts before applying.", 409, "stale_plan");
    }
    const preview = propose(state, input);
    if (!preview.canApply) throw new DomainError("No funded changes to apply.", 422, "unfunded_plan");
    const changes = preview.changes.filter(c => c.assignedCents !== c.previousAssignedCents)
      .map(({ categoryId, assignedCents, previousAssignedCents }) => ({ categoryId, assignedCents, previousAssignedCents }));
    for (const { categoryId, assignedCents } of changes) assignBudget(db, { month, categoryId, assignedCents });
    const next = planningState(db, month);
    return { ...next.plan, changes, undo: assignmentUndo(next, changes) };
  });
}
