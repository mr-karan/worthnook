import { CreditCard } from "lucide-react";

import type { BudgetCategoryPlan, CategoryStatus, CategoryTarget } from "@/api/budget";
import { Badge } from "@/components/ui/badge";
import { formatShortDate, parseIsoDate } from "@/lib/dates";
import { fmtCents, fmtCentsSigned } from "@/lib/money";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export function weekdayName(weekday: number): string {
  return WEEKDAYS[weekday] ?? "";
}

export function ordinal(day: number): string {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${["th", "st", "nd", "rd"][day % 10] ?? "th"}`;
}

function shortDate(ymd: string): string {
  const date = parseIsoDate(ymd);
  return date ? formatShortDate(date) : ymd;
}

export function targetSentence(target: CategoryTarget): string {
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
      return `Have ${fmtCents(target.amountCents)} by ${shortDate(target.dueDate)}${repeat}`;
    }
  }
}

/** States the status in words, so the pill's colour is never the only signal. */
export function categoryNote(category: BudgetCategoryPlan): string | null {
  const progress = category.targetProgress;
  switch (category.status) {
    case "overspent":
      return `Overspent ${fmtCents(-category.availableCents)}`;
    case "overspent_card":
      return `Overspent on card ${fmtCents(category.creditOverspentCents)}`;
    case "underfunded": {
      if (progress === null) return null;
      const due = progress.dueDate !== null ? ` by ${shortDate(progress.dueDate)}`
        : category.target?.kind === "monthly" && category.target.dueDay !== null ? ` by the ${ordinal(category.target.dueDay)}`
          : " this month";
      return `${fmtCents(progress.toGoCents)} more needed${due}`;
    }
    case "funded":
      if (progress?.expired) return "Target date passed";
      return progress !== null ? "Funded" : null;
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

const STATUS_VARIANT: Record<CategoryStatus, "money-out" | "warning" | "money-in" | "secondary"> = {
  overspent: "money-out",
  // Card-only overspending is a warning: it does not come out of Ready to Assign.
  overspent_card: "warning",
  underfunded: "warning",
  funded: "money-in",
  empty: "secondary",
};

export const STATUS_LABEL: Record<CategoryStatus, string> = {
  overspent: "Overspent",
  overspent_card: "Overspent on card",
  underfunded: "Underfunded",
  funded: "Funded",
  empty: "Empty",
};

export function AvailablePill({ category }: { category: BudgetCategoryPlan }) {
  return (
    <Badge
      variant={STATUS_VARIANT[category.status]}
      className={cn("h-6 px-2.5 text-sm font-semibold tabular-nums",
        // Only a balance that needs a decision keeps its chip.
        (category.status === "funded" || category.status === "empty") && "bg-transparent px-0",
        category.status === "empty" && "text-muted-foreground")}
      data-status={category.status}
      data-overspent={category.status === "overspent_card" ? "credit" : category.status === "overspent" ? "cash" : undefined}
    >
      {category.status === "overspent_card" ? <CreditCard data-icon="inline-start" aria-hidden="true" /> : null}
      <span className="sr-only">{STATUS_LABEL[category.status]}: </span>
      <span data-slot="plan-amount">{fmtCentsSigned(category.availableCents)}</span>
    </Badge>
  );
}
