import { CreditCard } from "lucide-react";

import type { BudgetCategoryPlan, CategoryStatus, CategoryTarget } from "@/api/budget";
import { Badge } from "@/components/ui/badge";
import { shortDate } from "@/lib/dates";
import { ColumnAmount } from "@/components/Figure";
import { fmtCents } from "@/lib/money";
import { cn } from "cn";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export function weekdayName(weekday: number): string {
  return WEEKDAYS[weekday] ?? "";
}

export function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}

/** `card`: the target pays off a credit card. */
export function targetSentence(target: CategoryTarget, card = false): string {
  if (card) {
    return target.kind === "by_date" ? `Pay off by ${shortDate(target.dueDate)}`
      : `Pay ${fmtCents(target.amountCents)} every ${target.kind === "weekly" ? weekdayName(target.weekday) : "month"}`;
  }
  switch (target.kind) {
    case "monthly": {
      const verb = target.behavior === "set_aside" ? "Set aside" : "Refill up to";
      const due = target.dueDay === null ? "" : ` by the ${ordinal(target.dueDay)}`;
      return `${verb} ${fmtCents(target.amountCents)} each month${due}`;
    }
    case "weekly": {
      const verb = target.behavior === "set_aside" ? "Set aside" : "Refill up to";
      return `${verb} ${fmtCents(target.amountCents)} every ${weekdayName(target.weekday)}`;
    }
    case "by_date": {
      const repeat = target.repeatMonths === null ? ""
        : target.repeatMonths === 12 ? ", every year"
          : target.repeatMonths === 1 ? ", every month"
            : `, every ${target.repeatMonths} months`;
      return `${target.countPurchases ? "Fund" : "Have"} ${fmtCents(target.amountCents)} by ${shortDate(target.dueDate)}${repeat}`;
    }
  }
}

export function categoryNote(category: BudgetCategoryPlan): string | null {
  const progress = category.targetProgress;
  switch (category.status) {
    case "overspent":
      return category.creditOverspentCents > 0
        ? `Overspent ${fmtCents(category.cashOverspentCents)} in cash and ${fmtCents(category.creditOverspentCents)} on cards`
        : `Overspent ${fmtCents(-category.availableCents)}`;
    case "overspent_card":
      return `Overspent on card ${fmtCents(category.creditOverspentCents)}`;
    case "underfunded": {
      if (progress === null) return null;
      const need = `${fmtCents(progress.toGoCents)} more needed`;
      // The date belongs to the whole amount, not to this month's part of it.
      if (progress.dueDate !== null && category.isCreditCardPayment) return `${need} this month to pay it off by ${shortDate(progress.dueDate)}`;
      if (progress.dueDate !== null) return `${need} this month · ${fmtCents(category.target!.amountCents)} by ${shortDate(progress.dueDate)}`;
      return category.target?.kind === "monthly" && category.target.dueDay !== null ? `${need} by the ${ordinal(category.target.dueDay)}` : `${need} this month`;
    }
    case "funded":
      // Its row says what is owed.
      if (category.isCreditCardPayment) return null;
      if (progress?.expired) return "Target date passed";
      return progress !== null ? "Target met" : null;
    case "empty":
      return null;
  }
}

/** How far this month's assignment has got towards the target's need, 0..100. */
export function fundedPercent(category: BudgetCategoryPlan): number | null {
  const progress = category.targetProgress;
  if (progress === null) return null;
  if (progress.neededCents === 0) return 100;
  return Math.round(((progress.neededCents - progress.toGoCents) / progress.neededCents) * 100);
}

export function isOverspent(status: CategoryStatus): boolean {
  return status === "overspent" || status === "overspent_card";
}

const STATUS_VARIANT: Record<CategoryStatus, "soft-out" | "soft-warning" | "soft-in" | "secondary"> = {
  overspent: "soft-out",
  // Card-only overspending is a warning: it does not come out of Ready to Assign.
  overspent_card: "soft-warning",
  underfunded: "soft-warning",
  funded: "soft-in",
  empty: "secondary",
};

export const STATUS_LABEL: Record<CategoryStatus, string> = {
  overspent: "Overspent",
  overspent_card: "Overspent on card",
  underfunded: "Needs money",
  funded: "Funded",
  empty: "Empty",
};

export const UNBACKED_LABEL = "Funded, but the plan is short";

/** `short` when the plan holds more than the accounts do. Green would then promise money that is not there. */
export function AvailablePill({ category, short = false }: { category: BudgetCategoryPlan; short?: boolean }) {
  const unbacked = short && category.status === "funded";
  return (
    <Badge
      variant={unbacked ? "secondary" : STATUS_VARIANT[category.status]}
      className={cn("h-auto min-h-7 min-w-20 justify-end rounded-lg px-2 text-sm font-bold tabular-nums", category.status === "funded" && !unbacked && "text-funded", category.status === "empty" && "text-muted-foreground")}
      data-status={category.status}
      data-overspent={category.status === "overspent_card" ? "credit" : category.status === "overspent" ? "cash" : undefined}
    >
      {category.status === "overspent_card" ? <CreditCard data-icon="inline-start" aria-hidden="true" /> : null}
      <span className="sr-only">{unbacked ? UNBACKED_LABEL : STATUS_LABEL[category.status]}: </span>
      <span data-slot="plan-amount"><ColumnAmount column="available" cents={category.availableCents} /></span>
    </Badge>
  );
}
