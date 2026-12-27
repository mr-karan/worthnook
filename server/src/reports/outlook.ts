import { activeOutflows, stepDue } from "../bills/schedule.ts";
import { dueDateIn, hasStarted } from "../budget/targets.ts";
import type { Db } from "../db/index.ts";
import { DomainError } from "../errors.ts";
import { householdToday, salaryDay } from "../ledger/settings.ts";
import { householdMonth, monthContaining, monthWindow } from "../month.ts";
import type { Forecast, Goal, SpendingRoom } from "../report_types.ts";
import { loadPlanInputs, projectPlan } from "../repos/budget.ts";
import { cashFlow } from "../repos/cash_flow.ts";
import { planningState } from "../repos/planning.ts";
import { addDays, addMonths, dayDiff, monthsBetween } from "../time.ts";

function money(n: number) {
  if (!Number.isSafeInteger(n)) throw new DomainError("Amount exceeds the supported range.", 422, "balance_out_of_range");
  return n;
}

export function spendingRoom(db: Db): SpendingRoom {
  const today = householdToday(db);
  const { month, endDate } = householdMonth(today, salaryDay(db));
  const { plan, pending, bills, cards } = planningState(db, month);
  const flow = cashFlow(db, today, addDays(endDate, 1));
  const cash = flow.accounts.filter(a => a.kind !== "credit_card");
  const lows = new Map(cash.map(a => [a.id, a.balanceCents]));
  const payday = flow.events.find(e => e.kind === "income" && e.date > today && lows.has(e.accountId))?.date ?? null;
  const through = payday ? addDays(payday, -1) : endDate;
  const days = dayDiff(through, today) + 1;
  for (const event of flow.events) {
    if (event.date > through || !lows.has(event.accountId)) continue;
    lows.set(event.accountId, Math.min(lows.get(event.accountId)!, event.withoutIncomeCents));
  }
  const accounts = cash.map(a => ({ name: a.name, lowCents: lows.get(a.id)! }));
  // Reserve each commitment once, even if its envelope is already funded.
  const reserves = new Map<string | null, number>();
  for (const bill of [...bills, ...cards]) {
    reserves.set(bill.categoryId, money((reserves.get(bill.categoryId) ?? 0) + ("amount" in bill ? bill.amount : bill.amountCents)));
  }
  // Even when the next annual premium falls outside this month, its envelope is spoken for.
  const billCategories = new Set(activeOutflows(db).map(row => row.categoryId));
  let everydayCents = 0;
  // Use cash itself as the ceiling. A negative envelope is never another source of funds,
  // and a card purchase with no funding is already part of the outstanding card balance.
  const { cashCents, laterAssignedCents } = plan.readyToAssignParts;
  let free = cashCents - pending - Math.max(0, laterAssignedCents);
  for (const row of plan.groups.flatMap(group => group.categories)) {
    const held = reserves.get(row.categoryId) ?? 0;
    reserves.delete(row.categoryId);
    const balance = Math.max(0, row.availableCents);
    const goal = row.target?.kind === "by_date";
    const targetGap = goal ? row.targetProgress?.toGoCents ?? 0 : 0;
    free -= Math.max(held, balance + targetGap);
    if (!goal && !row.isCreditCardPayment && !billCategories.has(row.categoryId)) everydayCents += balance;
  }
  for (const amount of reserves.values()) free -= amount;
  const liquid = accounts.reduce((sum, a) => sum + a.lowCents, 0);
  const shortfallCents = money(Math.max(0, -free, ...accounts.map(a => -a.lowCents)));
  const availableCents = accounts.some(a => a.lowCents < 0) ? 0 :
    money(Math.max(0, Math.min(everydayCents + Math.min(0, free), liquid)));
  return { days, through, payday, everydayCents: money(everydayCents), availableCents, shortfallCents,
    dailyCents: Math.floor(availableCents / days), accounts };
}

export function goals(db: Db, categoryId?: string, contribution?: number): Goal[] {
  const today = householdToday(db);
  const startDay = salaryDay(db);
  const month = monthContaining(today, startDay);
  const inputs = loadPlanInputs(db, month, today);
  const plan = projectPlan(inputs);
  return plan.groups.flatMap(group => group.categories).flatMap((row): Goal[] => {
    const target = [row.target, ...row.laterTargets ?? []].find(t => t?.kind === "by_date");
    const progress = target === row.target ? row.targetProgress : null;
    if (target?.kind !== "by_date" || (categoryId && categoryId !== row.categoryId)) return [];
    // A goal that starts later is paced from its first month.
    const first = hasStarted(target, month) ? month : target.startMonth!;
    const dueDate = dueDateIn(target, { month: first, startDay });
    const countedCents = progress ? progress.countedCents ?? null : target.countPurchases ? 0 : null;
    const coveredCents = money(Math.max(0, row.availableCents + (countedCents ?? 0)));
    const gapCents = money(Math.max(0, target.amountCents - row.availableCents - (countedCents ?? 0)));
    const periods = monthsBetween(first, monthContaining(dueDate, startDay)) + 1;
    // Once money has been assigned this month, repeating that contribution starts next month.
    const skipCurrent = first === month && row.assignedCents > 0 && periods > 1;
    const starts = skipCurrent ? monthWindow(addMonths(month, 1), startDay).startDate : first === month ? today : monthWindow(first, startDay).startDate;
    const requiredCents = dueDate < today || periods < 1 ? null : Math.ceil(gapCents / (periods - Number(skipCurrent)));
    const monthlyCents = contribution ?? (skipCurrent ? row.assignedCents : requiredCents ?? 0);
    const offset = monthlyCents ? Math.ceil(gapCents / monthlyCents) - 1 + Number(skipCurrent) : Infinity;
    const completion = !gapCents ? today : offset === 0 ? starts : offset > 1200 ? null
      : monthWindow(addMonths(first, offset), startDay).startDate;
    const entries = Array.from({ length: 12 }, (_, i) => {
      const window = monthWindow(addMonths(month, -i), startDay);
      return { ...window, assignedCents: inputs.assigned.get(row.categoryId)?.get(window.month) ?? 0,
        spendingCents: -(inputs.activity.get(row.categoryId)?.get(window.month) ?? 0) };
    }).filter(r => r.assignedCents || r.spendingCents);
    return [{ categoryId: row.categoryId, name: row.categoryName, dueDate, starts, targetCents: target.amountCents,
      availableCents: row.availableCents, coveredCents, countedCents, gapCents, requiredCents, monthlyCents, completion, history: entries }];
  });
}

export function forecast(db: Db, months: number, everyday: number, extra: number, cut: number): Forecast {
  if (cut > everyday) throw new DomainError("The reduction exceeds everyday spending.", 400, "invalid_amount");
  const today = householdToday(db);
  const boundary = (i: number) => stepDue({ cadence: "monthly", anchorDay: null }, today, i);
  const flow = cashFlow(db, today, addDays(boundary(months), -1));
  // Cash less card debt. Internal transfers change neither the household balance nor its low point.
  const openingCents = money(flow.accounts.reduce((sum, row) => sum + row.balanceCents, 0));
  const events = flow.events.filter(e => e.kind !== "transfer");
  const paths = (["current", "extra", "adjusted"] as const).map(kind => {
    const difference = kind === "current" ? 0 : kind === "extra" ? -extra : cut - extra;
    let balance = openingCents, lowCents = balance, lowDate = today, index = 0;
    function apply(date: string, amount: number) {
      balance = money(balance + amount);
      if (balance < lowCents) {
        lowDate = date < today ? today : date;
        lowCents = balance;
      }
    }
    const points = Array.from({ length: months }, (_, i) => {
      const date = addDays(boundary(i + 1), -1);
      apply(boundary(i), money(difference - everyday));
      while (index < events.length && events[index]!.date <= date) {
        const event = events[index++]!;
        apply(event.date, event.amountCents);
      }
      return { date, balanceCents: balance };
    });
    return { kind, points, lowCents, lowDate, differenceCents: money(difference * months) };
  });
  return { today, openingCents, paths, hasIncome: events.some(e => e.kind === "income") };
}
