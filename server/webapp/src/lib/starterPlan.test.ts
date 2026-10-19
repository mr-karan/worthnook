import { describe, expect, test } from "vitest";

import {
  createStarterPlan,
  STARTER_CATEGORY_CONCURRENCY,
  STARTER_PLAN,
  type StarterPlanDeps,
} from "./starterPlan";

interface Recorded {
  groups: { name: string; isIncome: boolean; sortOrder: number }[];
  categories: { name: string; groupId: string; sortOrder: number }[];
}

function harness(
  overrides: Partial<Pick<StarterPlanDeps, "existingGroups" | "existingCategories">> = {},
  failOnGroup?: string,
): { deps: StarterPlanDeps; recorded: Recorded } {
  const recorded: Recorded = { groups: [], categories: [] };
  let counter = 0;
  return {
    recorded,
    deps: {
      existingGroups: overrides.existingGroups ?? [],
      existingCategories: overrides.existingCategories ?? [],
      createGroup: async (vars) => {
        if (vars.name === failOnGroup) throw new Error("server said no");
        recorded.groups.push(vars);
        counter += 1;
        return { id: `new-group-${counter}` };
      },
      createCategory: async (vars) => {
        recorded.categories.push(vars);
      },
    },
  };
}

describe("starter plan", () => {
  test("creates every group and category in the listed order with matching sortOrder", async () => {
    const { deps, recorded } = harness();
    const result = await createStarterPlan(deps);

    expect(recorded.groups.map((g) => g.name)).toEqual([
      "Home & Bills",
      "Daily Living",
      "Lifestyle",
      "Savings & Goals",
    ]);
    expect(recorded.groups.map((g) => g.sortOrder)).toEqual([0, 1, 2, 3]);
    expect(recorded.groups.every((g) => g.isIncome === false)).toBe(true);

    // Categories arrive group by group, numbered from 0 within their group.
    expect(recorded.categories.map((c) => c.name)).toEqual([
      "Rent", "Utilities", "Phone & Internet", "Subscriptions",
      "Groceries", "Transport", "Health",
      "Eating Out", "Shopping", "Entertainment",
      "Investments", "Emergency Fund",
    ]);
    expect(recorded.categories.filter((c) => c.groupId === "new-group-1").map((c) => c.sortOrder))
      .toEqual([0, 1, 2, 3]);
    expect(recorded.categories.filter((c) => c.groupId === "new-group-4").map((c) => c.sortOrder))
      .toEqual([0, 1]);

    expect(result).toEqual({
      groupsCreated: 4,
      groupsReused: 0,
      categoriesCreated: STARTER_PLAN.flatMap((g) => g.categories).length,
      categoriesSkipped: 0,
    });
  });

  test("reuses a group of the same name instead of duplicating it", async () => {
    const { deps, recorded } = harness({
      existingGroups: [{ id: "existing-lifestyle", name: "  lifestyle ", sortOrder: 0 }],
    });
    const result = await createStarterPlan(deps);

    expect(recorded.groups.map((g) => g.name)).toEqual([
      "Home & Bills",
      "Daily Living",
      "Savings & Goals",
    ]);
    expect(result.groupsCreated).toBe(3);
    expect(result.groupsReused).toBe(1);
    // A reused group keeps its order; created groups append after it instead of tying at 0.
    expect(recorded.groups.map((g) => g.sortOrder)).toEqual([1, 2, 3]);
    expect(recorded.categories.filter((c) => c.groupId === "existing-lifestyle").map((c) => c.name))
      .toEqual(["Eating Out", "Shopping", "Entertainment"]);
  });

  // Absolute 0..3 group orders would tie with the user's existing plan.
  test("appends after the highest existing group order rather than restarting at 0", async () => {
    const { deps, recorded } = harness({
      existingGroups: [
        { id: "income", name: "Income", sortOrder: 7 },
        { id: "misc", name: "Miscellaneous", sortOrder: 2 },
      ],
    });
    await createStarterPlan(deps);
    expect(recorded.groups.map((g) => [g.name, g.sortOrder])).toEqual([
      ["Home & Bills", 8],
      ["Daily Living", 9],
      ["Lifestyle", 10],
      ["Savings & Goals", 11],
    ]);
  });

  // One level down: starter categories land after a reused group's existing 0..n.
  test("appends categories after the highest order already in their group", async () => {
    const { deps, recorded } = harness({
      existingGroups: [{ id: "existing-daily", name: "Daily Living", sortOrder: 4 }],
      existingCategories: [
        { name: "Commute", groupId: "existing-daily", sortOrder: 0 },
        { name: "Chemist", groupId: "existing-daily", sortOrder: 5 },
        { name: "Something else", groupId: "other-group", sortOrder: 40 },
      ],
    });
    await createStarterPlan(deps);
    expect(recorded.categories.filter((c) => c.groupId === "existing-daily").map((c) => [c.name, c.sortOrder]))
      .toEqual([["Groceries", 6], ["Transport", 7], ["Health", 8]]);
    expect(recorded.groups[0]?.name).toBe("Home & Bills");
    expect(recorded.categories.filter((c) => c.groupId === "new-group-1").map((c) => c.sortOrder))
      .toEqual([0, 1, 2, 3]);
  });

  test("skips a category that already exists in that group but not the same name elsewhere", async () => {
    const { deps, recorded } = harness({
      existingGroups: [
        { id: "existing-daily", name: "Daily Living", sortOrder: 0 },
        { id: "existing-life", name: "Lifestyle", sortOrder: 1 },
      ],
      existingCategories: [
        { name: "groceries", groupId: "existing-daily", sortOrder: 0 },
        // Same name in another group must still be created: membership decides the skip.
        { name: "Shopping", groupId: "existing-daily", sortOrder: 1 },
      ],
    });
    const result = await createStarterPlan(deps);

    expect(recorded.categories.filter((c) => c.groupId === "existing-daily").map((c) => c.name))
      .toEqual(["Transport", "Health"]);
    expect(recorded.categories.filter((c) => c.groupId === "existing-life").map((c) => c.name))
      .toEqual(["Eating Out", "Shopping", "Entertainment"]);
    expect(result.categoriesSkipped).toBe(1);
    expect(result.categoriesCreated).toBe(STARTER_PLAN.flatMap((g) => g.categories).length - 1);
  });

  test("running it twice against the created plan is a no-op", async () => {
    const first = harness();
    await createStarterPlan(first.deps);

    const second = harness({
      existingGroups: first.recorded.groups.map((group, index) => ({
        id: `new-group-${index + 1}`,
        name: group.name,
        sortOrder: group.sortOrder,
      })),
      existingCategories: first.recorded.categories,
    });
    const result = await createStarterPlan(second.deps);

    expect(second.recorded.groups).toEqual([]);
    expect(second.recorded.categories).toEqual([]);
    expect(result).toEqual({
      groupsCreated: 0,
      groupsReused: STARTER_PLAN.length,
      categoriesCreated: 0,
      categoriesSkipped: STARTER_PLAN.flatMap((g) => g.categories).length,
    });
  });

  test("a failure part-way leaves a partial plan the next run completes", async () => {
    const { deps, recorded } = harness({}, "Lifestyle");
    await expect(createStarterPlan(deps)).rejects.toThrow("server said no");
    expect(recorded.groups.map((g) => g.name)).toEqual(["Home & Bills", "Daily Living"]);
    expect(recorded.categories).toHaveLength(7);
  });

  // Sixteen sequential requests took about 35 s on a slow link.
  test("creates a group's categories a few at a time, never more than the bound", async () => {
    const { deps } = harness();
    let inFlight = 0;
    let peak = 0;
    const created: string[] = [];
    deps.createCategory = async (vars) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      created.push(vars.name);
    };
    await createStarterPlan(deps);
    expect(peak).toBe(STARTER_CATEGORY_CONCURRENCY);
    expect(created).toHaveLength(STARTER_PLAN.flatMap((g) => g.categories).length);
  });

  test("a failed category stops new creates and rejects with that failure", async () => {
    const { deps } = harness();
    const started: string[] = [];
    deps.createCategory = async (vars) => {
      started.push(vars.name);
      await new Promise((resolve) => setTimeout(resolve, 1));
      if (vars.name === "Utilities") throw new Error("category rejected");
    };
    await expect(createStarterPlan(deps)).rejects.toThrow("category rejected");
    // The first group's four creates were already in flight; no later group starts.
    expect(started).toEqual(["Rent", "Utilities", "Phone & Internet", "Subscriptions"]);
  });
});
