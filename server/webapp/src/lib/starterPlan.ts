// The starter envelope plan offered at first run. Names match the server's starter categories.
// Hook-free so ordering and reuse rules are unit-testable without a query client.

export interface StarterGroupSpec {
  name: string;
  categories: string[];
}

export const STARTER_PLAN: readonly StarterGroupSpec[] = [
  { name: "Home & Bills", categories: ["Rent", "Utilities", "Phone & Internet", "Subscriptions"] },
  { name: "Daily Living", categories: ["Groceries", "Transport", "Health"] },
  { name: "Lifestyle", categories: ["Eating Out", "Shopping", "Entertainment"] },
  { name: "Savings & Goals", categories: ["Investments", "Emergency Fund"] },
];

export interface StarterPlanDeps {
  /** Groups that already exist, so a partial earlier run is reused. Their
      `sortOrder` is what new rows are appended after. */
  existingGroups: readonly { id: string; name: string; sortOrder: number }[];
  existingCategories: readonly {
    name: string;
    groupId: string | null;
    sortOrder: number;
  }[];
  createGroup: (vars: {
    name: string;
    isIncome: boolean;
    sortOrder: number;
  }) => Promise<{ id: string }>;
  createCategory: (vars: {
    name: string;
    groupId: string;
    sortOrder: number;
  }) => Promise<unknown>;
}

export interface StarterPlanResult {
  groupsCreated: number;
  groupsReused: number;
  categoriesCreated: number;
  categoriesSkipped: number;
}

function normalise(name: string): string {
  return name.trim().toLowerCase();
}

/** One past the highest order in `rows` (0 when empty), so a new row appends
 *  rather than ties; the server sorts the plan purely by these numbers. */
function nextOrder(rows: readonly { sortOrder: number }[]): number {
  return rows.reduce((highest, row) => Math.max(highest, row.sortOrder), -1) + 1;
}

/**
 * Create the starter plan, resumably: an existing group is reused and an
 * existing category skipped. Creation is sequential so sortOrder matches write
 * order and a partial failure is completed by the next run.
 *
 * Orders are derived, never absolute: new rows append after the highest existing
 * order (groups globally, categories within their group) so they never tie with
 * an existing plan. Reused rows keep their order.
 */
export async function createStarterPlan(
  deps: StarterPlanDeps,
): Promise<StarterPlanResult> {
  const groupsByName = new Map<string, { id: string }>();
  for (const group of deps.existingGroups) {
    // First writer wins, so a duplicate name does not make reuse depend on list order.
    if (!groupsByName.has(normalise(group.name))) {
      groupsByName.set(normalise(group.name), { id: group.id });
    }
  }

  const result: StarterPlanResult = {
    groupsCreated: 0,
    groupsReused: 0,
    categoriesCreated: 0,
    categoriesSkipped: 0,
  };

  let groupOrder = nextOrder(deps.existingGroups);

  for (const spec of STARTER_PLAN) {
    const key = normalise(spec.name);
    let group = groupsByName.get(key);
    if (group) {
      result.groupsReused += 1;
    } else {
      group = await deps.createGroup({
        name: spec.name,
        isIncome: false,
        sortOrder: groupOrder,
      });
      groupOrder += 1;
      groupsByName.set(key, group);
      result.groupsCreated += 1;
    }

    const siblings = deps.existingCategories.filter(
      (category) => category.groupId === group.id,
    );
    const taken = new Set(siblings.map((category) => normalise(category.name)));
    let categoryOrder = nextOrder(siblings);

    for (const name of spec.categories) {
      if (taken.has(normalise(name))) {
        result.categoriesSkipped += 1;
        continue;
      }
      await deps.createCategory({
        name,
        groupId: group.id,
        sortOrder: categoryOrder,
      });
      categoryOrder += 1;
      taken.add(normalise(name));
      result.categoriesCreated += 1;
    }
  }

  return result;
}
