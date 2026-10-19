// Names match the server's starter categories.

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
  /** Reused by name so a partial earlier run resumes; new rows append after their `sortOrder`. */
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

/** Appends instead of tying, because the server sorts the plan purely by these numbers. */
function nextOrder(rows: readonly { sortOrder: number }[]): number {
  return rows.reduce((highest, row) => Math.max(highest, row.sortOrder), -1) + 1;
}

/** Enough to cut a slow link's round trips, few enough not to flood a small server. */
export const STARTER_CATEGORY_CONCURRENCY = 4;

/** After the first failure no new task starts; rejects with it once in-flight tasks end. */
async function runBounded(tasks: readonly (() => Promise<unknown>)[], limit: number): Promise<void> {
  let next = 0;
  const failures: unknown[] = [];
  const worker = async () => {
    while (failures.length === 0 && next < tasks.length) {
      const task = tasks[next];
      next += 1;
      try {
        await task();
      } catch (error) {
        failures.push(error);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  if (failures.length > 0) throw failures[0];
}

/** Resumable: existing rows are reused, and sortOrder is fixed up front so write order does not matter and a rerun completes a partial failure. */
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
    const groupId = group.id;
    const creates: (() => Promise<unknown>)[] = [];

    for (const name of spec.categories) {
      if (taken.has(normalise(name))) {
        result.categoriesSkipped += 1;
        continue;
      }
      const sortOrder = categoryOrder;
      categoryOrder += 1;
      taken.add(normalise(name));
      creates.push(async () => {
        await deps.createCategory({ name, groupId, sortOrder });
        result.categoriesCreated += 1;
      });
    }
    await runBounded(creates, STARTER_CATEGORY_CONCURRENCY);
  }

  return result;
}
