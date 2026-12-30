import { monthContaining } from "../month.ts";
import { addMonths, dayDiff, lastDayOfMonth, monthsBetween } from "../time.ts";

/** `set_aside` adds the amount regardless; `refill` tops the balance up to it. */
export type TargetBehavior = "set_aside" | "refill";

/** Applies from `startMonth` through `endMonth`. Without either it applies to every month. */
export type CategoryTarget = { startMonth?: string; endMonth?: string } & (
  | { kind: "monthly"; behavior: TargetBehavior; amountCents: number; dueDay: number | null }
  | { kind: "weekly"; behavior: TargetBehavior; amountCents: number; weekday: number }
  | { kind: "by_date"; countPurchases?: boolean; amountCents: number; dueDate: string; repeatMonths: number | null });

export function hasStarted(target: CategoryTarget, month: string): boolean {
  return target.startMonth === undefined || target.startMonth <= month;
}

/** Clients render this word instead of deciding the state from the figures. */
export type CategoryStatus = "overspent" | "overspent_card" | "underfunded" | "funded" | "empty";

export interface TargetProgress {
  neededCents: number;
  /** Never negative. */
  toGoCents: number;
  /** Null for monthly and weekly targets. */
  dueDate: string | null;
  expired: boolean;
  countedCents?: number;
}

export interface TargetMonth {
  month: string;
  startDay: number;
  startDate: string;
  endDate: string;
}

export interface EnvelopeFigures {
  assignedCents: number;
  activityCents: number;
  availableCents: number;
}

/** Clamps to the target month's last day (31 Jan + 1 month is 28 or 29 Feb). */
function addMonthsToDate(ymd: string, months: number): string {
  const month = addMonths(ymd.slice(0, 7), months);
  const last = lastDayOfMonth(month);
  const day = Math.min(Number(ymd.slice(8, 10)), Number(last.slice(8, 10)));
  return `${month}-${String(day).padStart(2, "0")}`;
}

function weekdayOf(ymd: string): number {
  return new Date(`${ymd}T00:00:00Z`).getUTCDay();
}

function countWeekdays(startDate: string, endDate: string, weekday: number): number {
  const days = dayDiff(endDate, startDate) + 1;
  const first = (weekday - weekdayOf(startDate) + 7) % 7;
  return first >= days ? 0 : Math.floor((days - 1 - first) / 7) + 1;
}

/** The date itself, or for a repeating target its first due date in or after the month. */
export function dueDateIn(target: Extract<CategoryTarget, { kind: "by_date" }>, period: Pick<TargetMonth, "month" | "startDay">): string {
  if (target.repeatMonths === null) return target.dueDate;
  const distance = monthsBetween(monthContaining(target.dueDate, period.startDay), period.month);
  const repeats = Math.max(0, Math.ceil(distance / target.repeatMonths));
  return addMonthsToDate(target.dueDate, repeats * target.repeatMonths);
}

/** Carryover is the balance before this month: available minus this month's assignment and activity. */
export function targetProgress(
  target: CategoryTarget,
  period: TargetMonth,
  figures: EnvelopeFigures,
  priorSpending?: (firstMonth: string | null) => number,
): TargetProgress {
  const carryover = figures.availableCents - figures.assignedCents - figures.activityCents;
  let neededCents: number;
  let dueDate: string | null = null;
  let expired = false;
  let countedCents: number | undefined;

  switch (target.kind) {
    case "monthly":
      neededCents = target.behavior === "set_aside"
        ? target.amountCents
        : Math.max(0, target.amountCents - carryover);
      break;
    case "weekly": {
      const periodCents = target.amountCents * countWeekdays(period.startDate, period.endDate, target.weekday);
      neededCents = target.behavior === "set_aside"
        ? periodCents
        : Math.max(0, periodCents - carryover);
      break;
    }
    case "by_date": {
      const due = dueDateIn(target, period);
      dueDate = due;
      const monthsLeft = monthsBetween(period.month, monthContaining(due, period.startDay)) + 1;
      let paidBefore = 0;
      if (target.countPurchases) {
        // A one-off project owns its category. A repeating project starts after the previous due month.
        const first = target.repeatMonths === null ? null
          : addMonths(monthContaining(due, period.startDay), 1 - target.repeatMonths);
        const previous = priorSpending?.(first) ?? 0;
        paidBefore = Math.max(0, previous);
        countedCents = Math.max(0, previous - figures.activityCents);
      }
      if (monthsLeft < 1) {
        expired = true;
        neededCents = 0;
      } else {
        neededCents = Math.ceil(Math.max(0, target.amountCents - carryover - paidBefore) / monthsLeft);
      }
      break;
    }
  }
  return { neededCents, toGoCents: Math.max(0, neededCents - figures.assignedCents), dueDate, expired, ...(countedCents !== undefined && { countedCents }) };
}

/**
 * A target on a card's payment envelope pays off the card, so it asks for no more than the debt that has no money yet.
 * A date target ignores its own amount and spreads that debt over the months left. A purchase its category paid for
 * brings its own money, and so asks for nothing here. `debt` leaves out the money already held, except this month's assignment.
 */
export function payoffProgress(target: CategoryTarget, period: TargetMonth, figures: EnvelopeFigures, debt: number): TargetProgress {
  let neededCents: number;
  let dueDate: string | null = null;
  let expired = false;
  if (target.kind === "by_date") {
    dueDate = dueDateIn(target, period);
    const monthsLeft = monthsBetween(period.month, monthContaining(dueDate, period.startDay)) + 1;
    expired = monthsLeft < 1;
    neededCents = expired ? 0 : Math.ceil(debt / monthsLeft);
  } else {
    neededCents = Math.min(debt, targetProgress(target, period, figures).neededCents);
  }
  return { neededCents, toGoCents: Math.max(0, neededCents - figures.assignedCents), dueDate, expired };
}

export interface Overspending {
  cashOverspentCents: number;
  creditOverspentCents: number;
}

/** `overspent_card` is a warning, not a cash deficit: it does not come out of Ready to Assign. */
export function categoryStatus(availableCents: number, overspending: Overspending, progress: TargetProgress | null): CategoryStatus {
  if (availableCents < 0) {
    return overspending.creditOverspentCents > 0 && overspending.cashOverspentCents === 0 ? "overspent_card" : "overspent";
  }
  if (progress !== null && progress.toGoCents > 0) return "underfunded";
  if (availableCents > 0 || progress !== null) return "funded";
  return "empty";
}

export interface CategoryTargetRow {
  kind: string;
  behavior: string | null;
  amountCents: number;
  dueDay: number | null;
  dueDate: string | null;
  repeatMonths: number | null;
  /** Empty for every month up to the end. */
  startMonth: string;
  endMonth: string | null;
}

/** `validateProjectedState` refuses unparseable rows, so a failure here is a programming error. */
export function targetFromRow(row: CategoryTargetRow): CategoryTarget {
  const behavior = row.behavior === "set_aside" || row.behavior === "refill" ? row.behavior : null;
  const months = { ...(row.startMonth && { startMonth: row.startMonth }), ...(row.endMonth && { endMonth: row.endMonth }) };
  if (row.kind === "monthly" && behavior !== null) {
    return { ...months, kind: "monthly", behavior, amountCents: row.amountCents, dueDay: row.dueDay };
  }
  if (row.kind === "weekly" && behavior !== null && row.dueDay !== null) {
    return { ...months, kind: "weekly", behavior, amountCents: row.amountCents, weekday: row.dueDay };
  }
  if (row.kind === "by_date" && row.dueDate !== null) {
    return { ...months, kind: "by_date", ...(row.behavior === "spend" && { countPurchases: true }), amountCents: row.amountCents, dueDate: row.dueDate, repeatMonths: row.repeatMonths };
  }
  throw new Error(`category_targets row has an impossible shape: ${JSON.stringify(row)}`);
}

export function targetToRow(target: CategoryTarget): CategoryTargetRow {
  const months = { startMonth: target.startMonth ?? "", endMonth: target.endMonth ?? null };
  switch (target.kind) {
    case "monthly":
      return { kind: "monthly", behavior: target.behavior, amountCents: target.amountCents, dueDay: target.dueDay, dueDate: null, repeatMonths: null, ...months };
    case "weekly":
      return { kind: "weekly", behavior: target.behavior, amountCents: target.amountCents, dueDay: target.weekday, dueDate: null, repeatMonths: null, ...months };
    case "by_date":
      return { kind: "by_date", behavior: target.countPurchases ? "spend" : null, amountCents: target.amountCents, dueDay: null, dueDate: target.dueDate, repeatMonths: target.repeatMonths, ...months };
  }
}
