import { expect, test, vi } from "vitest";

import type { Db } from "../db/index.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { clearCategoryTarget, setCategoryTarget } from "../repos/budget_targets.ts";
import { testApp } from "../test_support.ts";

function makeApp() {
  const db = migratedTestDb();
  db.update(schema.settings).set({ timezone: "Asia/Kolkata" }).run();
  return testApp({}, db);
}

const at = 1_700_000_000_000;

function seed(db: Db) {
  db.insert(schema.accounts)
    .values({ id: "a1", name: "HDFC", openingBalanceCents: 1_000_00, createdAt: at })
    .run();
  db.insert(schema.categoryGroups)
    .values({ id: "g1", name: "Bills", isIncome: false, sortOrder: 0 })
    .run();
  db.insert(schema.categories)
    .values([
      { id: "food", name: "Food", groupId: "g1", sortOrder: 0 },
      { id: "rent", name: "Rent", groupId: "g1", sortOrder: 1 },
    ])
    .run();
}

test("default plan follows the household month across the UTC boundary", async () => {
  const { app, db } = makeApp();
  seed(db);
  db.insert(schema.recurrences).values({
    id: "rent-nov",
    name: "Rent",
    accountId: "a1",
    categoryId: "rent",
    amountCents: -50_00,
    nextDueDate: "2026-11-01",
    cadence: "monthly",
  }).run();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-10-31T19:00:00Z"));
    const response = await app.request("/api/v1/budget/plan");
    expect(response.status).toBe(200);
    const plan = await response.json() as {
      month: string;
      groups: Array<{ categories: Array<{ categoryId: string; upcomingCents: number }> }>;
    };
    expect(plan.month).toBe("2026-11");
    expect(plan.groups.flatMap((group) => group.categories).find((row) => row.categoryId === "rent")?.upcomingCents).toBe(50_00);
  } finally {
    vi.useRealTimers();
  }
});

test("the plan period says how much of the month has passed on the household's today", async () => {
  const { app } = makeApp();
  vi.useFakeTimers();
  try {
    // 20:00 UTC on 14 Feb is already 15 Feb in Kolkata.
    vi.setSystemTime(new Date("2026-02-14T20:00:00Z"));
    const period = async (month: string) =>
      ((await (await app.request(`/api/v1/budget/plan?month=${month}`)).json()) as { period: unknown }).period;
    expect(await period("2026-02")).toEqual({ startDate: "2026-02-01", endDate: "2026-02-28", elapsedDays: 15, totalDays: 28 });
    expect(await period("2026-01")).toEqual({ startDate: "2026-01-01", endDate: "2026-01-31", elapsedDays: 31, totalDays: 31 });
    expect(await period("2026-03")).toEqual({ startDate: "2026-03-01", endDate: "2026-03-31", elapsedDays: 0, totalDays: 31 });
  } finally {
    vi.useRealTimers();
  }
});

test.each(["2026-00", "2026-13", "2026-99"])("budget month %s cannot be read or assigned", async (month) => {
  const { app, db } = makeApp();
  seed(db);
  const get = await app.request(`/api/v1/budget/plan?month=${month}`);
  expect(get.status).toBe(400);
  const assign = await app.request("/api/v1/budget/assign", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ categoryId: "food", month, assignedCents: 100 }),
  });
  expect(assign.status).toBe(400);
  expect(db.select().from(schema.budgets).all()).toHaveLength(0);
});

async function send(app: ReturnType<typeof makeApp>["app"], method: string, path: string, body?: unknown) {
  return app.request(`/api/v1/budget${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

type PlanCategory = { categoryId: string; assignedCents: number; status: string; targetProgress: { toGoCents: number } | null };
type Plan = { readyToAssign: number; underfundedCents: number; targetsNeededCents: number; groups: { categories: PlanCategory[] }[] };

function category(plan: Plan, id: string): PlanCategory {
  const found = plan.groups.flatMap((g) => g.categories).find((c) => c.categoryId === id);
  if (!found) throw new Error(`no category ${id}`);
  return found;
}

const rentTarget = { kind: "monthly", behavior: "set_aside", amountCents: 800_00, dueDay: null };
const foodTarget = { kind: "monthly", behavior: "refill", amountCents: 500_00, dueDay: 1 };

test("a move answers with the new plan, and a bad one saves nothing", async () => {
  const { app, db } = makeApp();
  seed(db);
  const move = { month: "2026-01", fromCategoryId: "food", toCategoryId: "rent", amountCents: 300_00 };
  for (const [bad, status] of [
    [{ month: "2026-1" }, 400], [{ amountCents: 0 }, 400], [{ amountCents: -50_00 }, 400], [{ amountCents: 50.5 }, 400],
    [{ toCategoryId: "food" }, 400], [{ toCategoryId: "nope" }, 404], [{ fromCategoryId: "nope" }, 404],
  ] as const) expect((await send(app, "POST", "/move", { ...move, ...bad })).status, JSON.stringify(bad)).toBe(status);
  expect(db.select().from(schema.budgets).all()).toEqual([]);
  const plan = (await (await send(app, "POST", "/move", { ...move, fromCategoryId: null })).json()) as Plan;
  expect([plan.readyToAssign, category(plan, "rent").assignedCents]).toEqual([700_00, 300_00]);
});

test("PUT /budget/targets sets a target and the plan reports what it needs", async () => {
  const { app, db } = makeApp();
  seed(db);
  const res = await send(app, "PUT", "/targets/rent", { month: "2026-10", target: rentTarget });
  expect(res.status).toBe(200);
  const plan = (await res.json()) as Plan;
  expect(category(plan, "rent")).toMatchObject({ status: "underfunded", targetProgress: { toGoCents: 800_00 } });
  expect(category(plan, "food")).toMatchObject({ status: "empty", targetProgress: null });
  expect(plan.underfundedCents).toBe(800_00);
  expect(plan.targetsNeededCents).toBe(800_00);
});

test("PUT /budget/targets refuses unknown categories, bad shapes and unknown keys", async () => {
  const { app, db } = makeApp();
  seed(db);
  expect((await send(app, "PUT", "/targets/nope", { month: "2026-10", target: rentTarget })).status).toBe(404);
  const weeklyWithoutDay = { kind: "weekly", behavior: "set_aside", amountCents: 1 };
  expect((await send(app, "PUT", "/targets/rent", { month: "2026-10", target: weeklyWithoutDay })).status).toBe(400);
  expect((await send(app, "PUT", "/targets/rent", { month: "2026-10", target: { ...rentTarget, extra: 1 } })).status).toBe(400);
  expect((await send(app, "PUT", "/targets/rent", { month: "2026-10", target: { ...rentTarget, amountCents: 0 } })).status).toBe(400);
});

test("a target that starts in January leaves December alone, and a target without a start applies to both", async () => {
  const { app, db } = makeApp();
  seed(db);
  const read = async (month: string) => (await (await send(app, "GET", "/plan?month=" + month)).json()) as Plan;
  const later = { ...rentTarget, startMonth: "2027-01" };
  await send(app, "PUT", "/targets/rent", { month: "2027-01", target: later });
  await send(app, "PUT", "/targets/food", { month: "2027-01", target: foodTarget });
  const december = await read("2026-12");
  expect(category(december, "rent")).toMatchObject({ status: "empty", targetProgress: null, target: later });
  expect(category(december, "food").status).toBe("underfunded");
  expect(december.underfundedCents).toBe(500_00);
  expect((await read("2027-01")).underfundedCents).toBe(1_300_00);
  const underfunded = async (month: string) => ((await (await send(app, "GET", `/auto-assign?month=${month}&categoryId=rent`)).json()) as
    { strategies: { strategy: string; deltaCents: number }[] }).strategies.find(s => s.strategy === "underfunded")?.deltaCents;
  expect([await underfunded("2026-12"), await underfunded("2027-01")]).toEqual([0, 800_00]);

  await send(app, "PUT", "/targets/rent", { month: "2026-12", target: rentTarget });
  expect((await read("2026-12")).underfundedCents).toBe(1_300_00);
});

test("a start month must be real and no later than a one-off due date", async () => {
  const { app, db } = makeApp();
  seed(db);
  const put = async (target: object) => (await send(app, "PUT", "/targets/rent", { month: "2026-12", target })).status;
  const trip = { kind: "by_date", amountCents: 1_00, dueDate: "2027-08-15", repeatMonths: null };
  expect(await put({ ...rentTarget, startMonth: "2027-13" })).toBe(400);
  expect(await put({ ...trip, startMonth: "2027-09" })).toBe(400);
  expect(await put({ ...trip, startMonth: "2027-08" })).toBe(200);
  expect(await put({ ...trip, repeatMonths: 12, startMonth: "2027-09" })).toBe(200);
});

test("PUT /budget/targets saves every target or none", async () => {
  const { app, db } = makeApp();
  seed(db);
  const put = (targets: object[]) => send(app, "PUT", "/targets", { month: "2026-10", targets });
  const rent = { categoryId: "rent", target: rentTarget };
  expect((await put([rent, { categoryId: "gone", target: foodTarget }])).status).toBe(404);
  expect((await put([rent, rent])).status).toBe(400);
  expect((await put([])).status).toBe(400);
  expect(db.select().from(schema.categoryTargets).all()).toEqual([]);
  const res = await put([rent, { categoryId: "food", target: foodTarget }]);
  expect(res.status).toBe(200);
  expect(((await res.json()) as Plan).underfundedCents).toBe(1_300_00);
});

test("DELETE /budget/targets removes the target", async () => {
  const { app, db } = makeApp();
  seed(db);
  await send(app, "PUT", "/targets/rent", { month: "2026-10", target: rentTarget });
  const res = await send(app, "DELETE", "/targets/rent?month=2026-10");
  expect(res.status).toBe(200);
  const plan = (await res.json()) as Plan;
  expect(category(plan, "rent").targetProgress).toBeNull();
  expect(plan.underfundedCents).toBe(0);
});

test("Auto-Assign underfunded funds targets in plan order and stops at Ready to Assign", async () => {
  const { app, db } = makeApp();
  seed(db);
  // Ready to Assign is the ₹1,000 opening balance; the targets want ₹1,300.
  await send(app, "PUT", "/targets/food", { month: "2026-10", target: foodTarget });
  await send(app, "PUT", "/targets/rent", { month: "2026-10", target: rentTarget });

  const preview = (await (await send(app, "GET", "/auto-assign?month=2026-10")).json()) as {
    strategies: { strategy: string; deltaCents: number }[];
  };
  expect(preview.strategies.find((s) => s.strategy === "underfunded")?.deltaCents).toBe(1_000_00);

  const res = await send(app, "POST", "/auto-assign", { month: "2026-10", strategy: "underfunded" });
  expect(res.status).toBe(200);
  const plan = (await res.json()) as Plan;
  expect(category(plan, "food")).toMatchObject({ assignedCents: 500_00, status: "funded" });
  expect(category(plan, "rent")).toMatchObject({ assignedCents: 500_00, status: "underfunded", targetProgress: { toGoCents: 300_00 } });
  expect(plan.readyToAssign).toBe(0);
});

test("Auto-Assign reset_assigned and assigned_last_month restore earlier figures", async () => {
  const { app, db } = makeApp();
  seed(db);
  await app.request("/api/v1/budget/assign", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categoryId: "rent", month: "2026-09", assignedCents: 400_00 }) });
  await app.request("/api/v1/budget/assign", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categoryId: "rent", month: "2026-10", assignedCents: 100_00 }) });

  const applied = (await (await send(app, "POST", "/auto-assign", { month: "2026-10", strategy: "assigned_last_month" })).json()) as Plan & {
    changes: { categoryId: string; previousAssignedCents: number; assignedCents: number }[];
  };
  let plan: Plan = applied;
  expect(category(plan, "rent").assignedCents).toBe(400_00);
  expect(applied.changes).toEqual([{ categoryId: "rent", previousAssignedCents: 100_00, assignedCents: 400_00 }]);

  plan = (await (await send(app, "POST", "/auto-assign", { month: "2026-10", strategy: "reset_assigned", categoryIds: ["rent"] })).json()) as Plan;
  expect(category(plan, "rent").assignedCents).toBe(0);
});

test("Auto-Assign from last month's spending leaves a card's payment envelope alone", async () => {
  const { app, db } = makeApp();
  seed(db);
  db.insert(schema.accounts).values({ id: "card", name: "Card", kind: "credit_card" }).run();
  db.insert(schema.transactions).values({ id: "lunch", accountId: "a1", categoryId: "food", amountCents: -200_00, date: "2026-09-10" }).run();
  const envelope = canonicalCreditCardPaymentCategoryId("card");
  await send(app, "POST", "/assign", { categoryId: envelope, month: "2026-10", assignedCents: 300_00 });
  const plan = (await (await send(app, "POST", "/auto-assign", { month: "2026-10", strategy: "spent_last_month" })).json()) as Plan;
  expect([category(plan, "food").assignedCents, category(plan, envelope).assignedCents]).toEqual([200_00, 300_00]);
});

test("Auto-Assign refuses an unknown strategy and an unknown category", async () => {
  const { app, db } = makeApp();
  seed(db);
  expect((await send(app, "POST", "/auto-assign", { month: "2026-10", strategy: "everything" })).status).toBe(400);
  expect((await send(app, "POST", "/auto-assign", { month: "2026-10", strategy: "reset_assigned", categoryIds: ["nope"] })).status).toBe(404);
});

test("a target for January to April hands back to the one before it", async () => {
  const { app, db } = makeApp();
  seed(db);
  const read = async (month: string) => category((await (await send(app, "GET", "/plan?month=" + month)).json()) as Plan, "food");
  const usual = { kind: "monthly", behavior: "set_aside", amountCents: 20_000_00, dueDay: null };
  const trip = { ...usual, amountCents: 48_000_00, startMonth: "2027-01", endMonth: "2027-04" };
  await send(app, "PUT", "/targets/food", { month: "2026-12", target: usual });
  await send(app, "PUT", "/targets/food", { month: "2026-12", target: trip });
  const before = { ...usual, endMonth: "2026-12" }, after = { ...usual, startMonth: "2027-05" };
  expect(await read("2026-12")).toMatchObject({ target: before, laterTargets: [trip, after], targetProgress: { neededCents: 20_000_00 } });
  for (const month of ["2027-01", "2027-04"]) expect(await read(month)).toMatchObject({ target: trip, laterTargets: [after], targetProgress: { neededCents: 48_000_00 } });
  expect(await read("2027-05")).toMatchObject({ target: after, targetProgress: { neededCents: 20_000_00 } });
  expect(await read("2027-05")).not.toHaveProperty("laterTargets");

  expect((await send(app, "PUT", "/targets/food", { month: "2026-12", target: { ...trip, endMonth: "2026-12" } })).status).toBe(400);
  await send(app, "DELETE", "/targets/food?month=2027-01&startMonth=2027-01&endMonth=2027-04");
  expect(await read("2027-02")).toMatchObject({ target: after, targetProgress: null });
  await send(app, "DELETE", "/targets/food?month=2027-01");
  expect(db.select().from(schema.categoryTargets).all()).toEqual([]);
});

test("random target changes match a month-by-month list", () => {
  const months = Array.from({ length: 14 }, (_, i) => `202${6 + Math.floor((i + 5) / 12)}-${String((i + 5) % 12 + 1).padStart(2, "0")}`);
  let seedValue = 7;
  const int = (n: number) => { seedValue = (seedValue * 1664525 + 1013904223) >>> 0; return Math.floor(seedValue / 2 ** 32 * n); };
  const { db } = makeApp();
  seed(db);
  for (let run = 0; run < 40; run++) {
    clearCategoryTarget(db, "food");
    const expected = new Map<string, number>();
    for (let step = 1; step <= 12; step++) {
      // The first and last months stand for everything before and after.
      const from = int(3) ? 1 + int(12) : 0, to = int(3) ? from + int(13 - from) : 13;
      const range = { ...(from > 0 && { startMonth: months[from] }), ...(to < 13 && { endMonth: months[to] }) };
      const clear = int(4) === 0;
      if (clear) clearCategoryTarget(db, "food", range);
      else setCategoryTarget(db, "food", { ...range, kind: "monthly", behavior: "set_aside", amountCents: step, dueDay: null });
      months.slice(from, to + 1).forEach(month => { if (clear) expected.delete(month); else expected.set(month, step); });
      const saved = db.select().from(schema.categoryTargets).all();
      const actual = months.map(month => saved.filter(row => row.startMonth <= month && (row.endMonth === null || row.endMonth >= month)).map(row => row.amountCents));
      expect(actual, `run ${run} step ${step}`).toEqual(months.map(month => expected.has(month) ? [expected.get(month)] : []));
    }
  }
});

test("copying a month with nothing in it leaves the plan alone", async () => {
  const { app, db } = makeApp();
  seed(db);
  await send(app, "POST", "/assign", { categoryId: "rent", month: "2026-10", assignedCents: 100_00 });
  for (const strategy of ["assigned_last_month", "spent_last_month", "average_assigned", "average_spent"]) {
    expect(await (await send(app, "POST", "/auto-assign", { month: "2026-10", strategy })).json(), strategy).toMatchObject({ changes: [] });
  }
});

test("an assignment made against an old amount is refused with the amount now", async () => {
  const { app, db } = makeApp();
  seed(db);
  const assign = async (body: object) => {
    const response = await app.request("/api/v1/budget/assign", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ categoryId: "food", month: "2026-12", ...body }) });
    return { status: response.status, body: await response.json() };
  };
  expect((await assign({ assignedCents: 100, expectedAssignedCents: 0 })).status).toBe(200);
  expect(await assign({ assignedCents: 300, expectedAssignedCents: 0 })).toMatchObject({ status: 409, body: { code: "assignment_changed", assignedCents: 100, changedBy: null } });
  expect(db.select().from(schema.budgets).get()?.assignedCents).toBe(100);
  expect((await assign({ assignedCents: 300, expectedAssignedCents: 100 })).status).toBe(200);
  expect((await assign({ assignedCents: 500 })).status).toBe(200);
});
