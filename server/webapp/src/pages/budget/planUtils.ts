import type { BudgetCategoryPlan, BudgetGroupPlan, CategoryStatus } from "@/api/budget";
import { isOverspent } from "./planStatus";

export type PlanFilter = Extract<CategoryStatus, "overspent" | "underfunded">;

function matches(status: CategoryStatus, filter: PlanFilter): boolean {
  return filter === "overspent" ? isOverspent(status) : status === filter;
}

/** Without the hidden categories that need no look this month. A group left empty goes too. */
export function listedGroups(groups: BudgetGroupPlan[]): BudgetGroupPlan[] {
  return groups.map((group) => ({ ...group, categories: group.categories.filter((category) => !category.tucked) }))
    .filter((group) => group.categories.length > 0);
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

/** Category names by ID. A name two groups share has its group in front, as in "Kids: Clothing". */
export function categoryLabels(groups: BudgetGroupPlan[]): Map<string, string> {
  const rows = groups.flatMap(({ groupName, categories }) => categories.map(({ categoryId, categoryName }) => ({ categoryId, categoryName, groupName })));
  const uses = new Map<string, number>();
  for (const { categoryName } of rows) uses.set(categoryName, (uses.get(categoryName) ?? 0) + 1);
  return new Map(rows.map(({ categoryId, categoryName, groupName }) => [categoryId, uses.get(categoryName)! > 1 ? `${groupName}: ${categoryName}` : categoryName]));
}
