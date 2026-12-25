import { expect, test, vi } from "vitest";

import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { loadPlanInputs, projectPlan } from "./budget.ts";
import { comparePlans, previewPlan } from "./planning.ts";

test("purchase history before assignment counts toward goals without entering rollover or leaking between options", () => {
  const db = migratedTestDb();
  db.insert(schema.accounts).values({ id: "cash", name: "Bank", openingBalanceCents: 100_000 }).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Trips" }).run();
  const month = "2026-05";
  const today = "2026-05-14";
  db.update(schema.settings).set({ salaryDay: 5 }).run();
  db.insert(schema.categories).values(["one", "repeat"].map(id => ({ id, name: id, groupId: "g" }))).run();
  for (const categoryId of ["one", "repeat"]) {
    db.insert(schema.categoryTargets).values({ categoryId, amountCents: 20_000, kind: "by_date", behavior: "spend",
      dueDate: "2026-05-20", repeatMonths: categoryId === "one" ? null : 2 }).run();
    db.insert(schema.budgets).values({ categoryId, month, assignedCents: 1000 }).run();
    for (const [date, amountCents] of [["2023-02-01", -2000], ["2026-04-04", -500], ["2026-04-05", -350], ["2026-04-06", 50]] as const) {
      db.insert(schema.transactions).values({ categoryId, date, amountCents, accountId: "cash", id: crypto.randomUUID() }).run();
    }
  }
  const inputs = loadPlanInputs(db, month, today);
  const original = projectPlan(inputs);
  const balances = Object.fromEntries(original.groups.flatMap(g => g.categories.map(row =>
    [row.categoryId, [row.availableCents, row.targetProgress?.countedCents]])));
  expect(balances).toEqual({ one: [1000, 2800], repeat: [1000, 300] });
  projectPlan(inputs, new Map([["one", 500]]));
  expect(projectPlan(inputs)).toEqual(original);
  const options = [1, 2, 3].map(n => ({ name: String(n), scenario: { kind: "assign" as const,
    assignments: [{ categoryId: "one", assignedCents: n * 100 }] } }));
  const statements = vi.spyOn(db.$client, "prepare");
  try {
    const single = previewPlan(db, { month, scenario: options[0]!.scenario });
    const singleReads = statements.mock.calls.length;
    expect(singleReads).toBeGreaterThan(0);
    statements.mockClear();
    const comparison = comparePlans(db, { month, options });
    expect(comparison.options[0]?.preview).toEqual(single);
    expect(statements.mock.calls.length).toBe(singleReads);
    expect(comparison.options.map(o => o.preview.changes[0]?.previousAssignedCents)).toEqual([1000, 1000, 1000]);
  } finally { statements.mockRestore(); }
});
