import type { BudgetCategoryPlan, BudgetGroupPlan, CategoryStatus } from "@/api/budget";
import { isOverspent } from "./planStatus";

export type PlanFilter = Extract<CategoryStatus, "overspent" | "underfunded">;

function matches(status: CategoryStatus, filter: PlanFilter): boolean {
  return filter === "overspent" ? isOverspent(status) : status === filter;
}

export function countFilters(categories: BudgetCategoryPlan[]): Record<PlanFilter, number> {
  return {
    overspent: categories.filter((category) => matches(category.status, "overspent")).length,
    underfunded: categories.filter((category) => matches(category.status, "underfunded")).length,
  };
}

export function filterGroups(groups: BudgetGroupPlan[], status: PlanFilter | null, term: string) {
  if (!status && !term) return groups;
  return groups.map((group) => ({
    ...group,
    categories: group.categories.filter((category) =>
      (!status || matches(category.status, status))
      && (group.groupName.toLowerCase().includes(term) || category.categoryName.toLowerCase().includes(term))),
  })).filter((group) => group.categories.length > 0);
}
