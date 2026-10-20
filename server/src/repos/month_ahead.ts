import { sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { transactions } from "../db/schema.ts";
import { monthContaining, monthWindow } from "../month.ts";
import { targetProgress } from "../budget/targets.ts";
import { addMonths, dayDiff } from "../time.ts";
import { underfundedAssignableCents } from "./auto_assign.ts";
import { type BudgetPlan, computeBudgetPlan } from "./budget.ts";
import { periodFlows } from "./overview.ts";
import { salaryDay } from "./salary_day.ts";

// The current month plus two: a plan funded further ahead than that reads the same to a person.
const MONTHS_CHECKED = 3;
const INCOME_BASIS_MONTHS = 3;

/** `ahead`: next month is funded. `current`: only this month is. `behind`: this month is not. */
export type MonthAheadState = "ahead" | "current" | "behind" | "no_targets";

/** Every target met, nothing overspent, and no money assigned that the household does not have. */
function isFunded(plan: BudgetPlan): boolean {
  return plan.underfundedCents === 0 && plan.readyToAssign >= 0
    && plan.groups.every((g) => g.categories.every((c) => c.status !== "overspent" && c.status !== "overspent_card"));
}

/** What the month's targets ask before any carried balance: a refill target counts in full, a by-date target its share. */
function targetsCostCents(plan: BudgetPlan, startDay: number): number {
  const period = { month: plan.month, startDay, startDate: plan.period.startDate, endDate: plan.period.endDate };
  let cents = 0;
  for (const c of plan.groups.flatMap((g) => g.categories)) {
    if (c.target === null) continue;
    const full = c.target.kind === "by_date" ? c.target : { ...c.target, behavior: "set_aside" as const };
    cents += targetProgress(full, period, c).neededCents;
  }
  return cents;
}

/**
 * The lower middle of the last three complete months' income, so one bonus month does not raise it.
 * A month that starts before the ledger's first row, or holds no income, is not complete.
 */
function expectedIncome(db: Db, month: string, startDay: number) {
  const first = db.select({ date: sql<string | null>`MIN(${transactions.date})` }).from(transactions).get()?.date ?? null;
  const incomes: number[] = [];
  for (let back = 1; back <= INCOME_BASIS_MONTHS && first !== null; back++) {
    const window = monthWindow(addMonths(month, -back), startDay);
    if (window.startDate < first) break;
    const { incomeCents } = periodFlows(db, window.startDate, window.endDate).flows;
    if (incomeCents > 0) incomes.push(incomeCents);
  }
  incomes.sort((a, b) => a - b);
  return { cents: incomes.length === 0 ? null : incomes[Math.floor((incomes.length - 1) / 2)]!, basisMonths: incomes.length };
}

/** Whether next month is funded before it starts, from the plan's own figures. */
export function computeMonthAhead(db: Db, today: string) {
  const startDay = salaryDay(db);
  const month = monthContaining(today, startDay);
  const plans = Array.from({ length: MONTHS_CHECKED }, (_, i) => computeBudgetPlan(db, addMonths(month, i), today));
  const [current, next] = [plans[0]!, plans[1]!];
  const hasTargets = current.groups.some((g) => g.categories.some((c) => c.target !== null));

  let fundedThrough: string | null = null;
  let funded = 0;
  if (hasTargets) {
    for (const plan of plans) {
      if (!isFunded(plan)) break;
      fundedThrough = plan.period.endDate;
      funded++;
    }
  }
  const state: MonthAheadState = !hasTargets ? "no_targets" : funded >= 2 ? "ahead" : funded === 1 ? "current" : "behind";

  return {
    today,
    month,
    state,
    fundedThrough,
    daysAhead: fundedThrough === null ? 0 : dayDiff(fundedThrough, today),
    next: {
      month: next.month,
      startDate: next.period.startDate,
      endDate: next.period.endDate,
      targetsCostCents: targetsCostCents(next, startDay),
      neededCents: next.targetsNeededCents,
      assignedCents: next.totals.assignedCents,
      toGoCents: next.underfundedCents,
      assignableCents: underfundedAssignableCents(next),
    },
    expectedIncome: expectedIncome(db, month, startDay),
  };
}

export type MonthAhead = ReturnType<typeof computeMonthAhead>;
