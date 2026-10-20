import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db: Db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    timezone: "Asia/Kolkata",
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

const at = 1_700_000_000_000;
const cardPayment = canonicalCreditCardPaymentCategoryId("card");

// October: food has ₹200 left, rent is spent out, fun is overspent on the card,
// and the card payment envelope holds the ₹200 of fun that was budgeted.
function seed(db: Db) {
  db.insert(schema.accounts).values([
    { id: "bank", name: "IDFC", onBudget: true, openingBalanceCents: 10_00_000_00, createdAt: at },
    { id: "card", name: "Axis", kind: "credit_card", onBudget: true, openingBalanceCents: 0, createdAt: at },
  ]).run();
  db.insert(schema.categoryGroups).values([
    { id: "bills", name: "Bills", isIncome: false, sortOrder: 0 },
    { id: "savings", name: "Savings & Goals", isIncome: false, sortOrder: 1 },
    { id: "income", name: "Income", isIncome: true, sortOrder: 2 },
  ]).run();
  db.insert(schema.categories).values([
    { id: "food", name: "Food", groupId: "bills", sortOrder: 0 },
    { id: "rent", name: "Rent", groupId: "bills", sortOrder: 1 },
    { id: "fun", name: "Fun", groupId: "bills", sortOrder: 2 },
    { id: "ef", name: "Emergency Fund", groupId: "savings", sortOrder: 0 },
    { id: "travel", name: "Travel Fund", groupId: "savings", sortOrder: 1 },
    { id: "salary", name: "Salary", groupId: "income", sortOrder: 0 },
  ]).run();
  db.insert(schema.budgets).values([
    { month: "2026-10", categoryId: "food", assignedCents: 500_00 },
    { month: "2026-10", categoryId: "rent", assignedCents: 800_00 },
    { month: "2026-10", categoryId: "fun", assignedCents: 200_00 },
    { month: "2026-10", categoryId: "ef", assignedCents: 1_000_00 },
  ]).run();
  db.insert(schema.transactions).values([
    { id: "t-food", accountId: "bank", categoryId: "food", date: "2026-10-05", amountCents: -300_00 },
    { id: "t-rent", accountId: "bank", categoryId: "rent", date: "2026-10-01", amountCents: -800_00 },
    { id: "t-fun", accountId: "card", categoryId: "fun", date: "2026-10-09", amountCents: -250_00 },
  ]).run();
}

async function send(app: ReturnType<typeof makeApp>["app"], method: string, path: string, body?: unknown) {
  return app.request(`/api/v1/budget${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function setGoals(app: ReturnType<typeof makeApp>["app"]) {
  await send(app, "PUT", "/targets/travel", {
    month: "2026-10",
    target: { kind: "by_date", amountCents: 4_00_000_00, dueDate: "2027-03-01", repeatMonths: null },
  });
  await send(app, "PUT", "/targets/ef", {
    month: "2026-10",
    target: { kind: "by_date", amountCents: 1_000_00, dueDate: "2027-10-01", repeatMonths: null },
  });
  await send(app, "PUT", "/targets/food", {
    month: "2026-10",
    target: { kind: "monthly", behavior: "refill", amountCents: 500_00, dueDay: null },
  });
}

type PlanCategory = { categoryId: string; assignedCents: number; availableCents: number; status: string };
type Plan = { readyToAssign: number; groups: { categories: PlanCategory[] }[] };

function category(plan: Plan, id: string): PlanCategory {
  const found = plan.groups.flatMap((g) => g.categories).find((c) => c.categoryId === id);
  if (!found) throw new Error(`no category ${id}`);
  return found;
}

test("GET /budget/goals lists by_date targets with progress, and an unfunded goal is behind, not overspent", async () => {
  const { app, db } = makeApp();
  seed(db);
  await setGoals(app);

  const res = await send(app, "GET", "/goals?month=2026-10");
  expect(res.status).toBe(200);
  const body = (await res.json()) as { month: string; goals: unknown[] };
  expect(body.month).toBe("2026-10");
  expect(body.goals).toEqual([
    {
      categoryId: "ef", categoryName: "Emergency Fund", groupName: "Savings & Goals",
      goalCents: 1_000_00, savedCents: 1_000_00, remainingCents: 0, dueDate: "2027-10-01",
      // The month's need ignores its own assignment, as on the plan: ceil(₹1,000 / 13).
      assignedCents: 1_000_00, neededCents: 76_93, toGoCents: 0, status: "reached",
    },
    {
      categoryId: "travel", categoryName: "Travel Fund", groupName: "Savings & Goals",
      goalCents: 4_00_000_00, savedCents: 0, remainingCents: 4_00_000_00, dueDate: "2027-03-01",
      // October to March is six months: ceil(₹4,00,000 / 6).
      assignedCents: 0, neededCents: 66_666_67, toGoCents: 66_666_67, status: "behind",
    },
  ]);

  const plan = (await (await send(app, "GET", "/plan?month=2026-10")).json()) as Plan;
  expect(category(plan, "travel").status).toBe("underfunded");
});

test("GET /budget/sweep previews each positive leftover and skips cards, goals and overspending", async () => {
  const { app, db } = makeApp();
  seed(db);
  await setGoals(app);

  const res = await send(app, "GET", "/sweep?month=2026-10&toCategoryId=travel");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    month: "2026-10",
    toCategoryId: "travel",
    moves: [{ categoryId: "food", categoryName: "Food", amountCents: 200_00 }],
    totalCents: 200_00,
  });
  const plan = (await (await send(app, "GET", "/plan?month=2026-10")).json()) as Plan;
  expect(category(plan, cardPayment).availableCents).toBe(200_00);
  expect(category(plan, "fun").availableCents).toBe(-50_00);
  expect(db.select().from(schema.budgets).all()).toHaveLength(4);
});

test("POST /budget/sweep moves every leftover in one command and the next month carries the goal", async () => {
  const { app, db } = makeApp();
  seed(db);
  await setGoals(app);
  const before = (await (await send(app, "GET", "/plan?month=2026-10")).json()) as Plan;

  const res = await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "travel" });
  expect(res.status).toBe(200);
  const plan = (await res.json()) as Plan & { moves: unknown[]; changes: unknown[] };
  expect(plan.moves).toEqual([{ categoryId: "food", categoryName: "Food", amountCents: 200_00 }]);
  expect(plan.changes).toEqual([
    { categoryId: "food", previousAssignedCents: 500_00, assignedCents: 300_00 },
    { categoryId: "travel", previousAssignedCents: 0, assignedCents: 200_00 },
  ]);
  expect(category(plan, "food")).toMatchObject({ assignedCents: 300_00, availableCents: 0 });
  expect(category(plan, "travel")).toMatchObject({ assignedCents: 200_00, availableCents: 200_00 });
  expect(category(plan, cardPayment).availableCents).toBe(200_00);
  expect(plan.readyToAssign).toBe(before.readyToAssign);

  const november = (await (await send(app, "GET", "/plan?month=2026-11")).json()) as Plan;
  expect(category(november, "food").availableCents).toBe(0);
  expect(category(november, "travel").availableCents).toBe(200_00);

  const again = (await (await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "travel" })).json()) as { moves: unknown[]; changes: unknown[] };
  expect(again).toMatchObject({ moves: [], changes: [] });
});

test("POST /budget/sweep moves only the chosen categories", async () => {
  const { app, db } = makeApp();
  seed(db);
  await setGoals(app);
  await send(app, "POST", "/assign", { categoryId: "rent", month: "2026-10", assignedCents: 900_00 });

  const res = await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "travel", categoryIds: ["rent"] });
  expect(res.status).toBe(200);
  const plan = (await res.json()) as Plan & { moves: unknown[] };
  expect(plan.moves).toEqual([{ categoryId: "rent", categoryName: "Rent", amountCents: 100_00 }]);
  expect(category(plan, "food").availableCents).toBe(200_00);
  expect(category(plan, "travel").availableCents).toBe(100_00);
});

test("POST /budget/sweep refuses a destination that is not a goal and a source that cannot sweep", async () => {
  const { app, db } = makeApp();
  seed(db);
  await setGoals(app);

  const notGoal = await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "rent" });
  expect(notGoal.status).toBe(422);
  expect(((await notGoal.json()) as { code: string }).code).toBe("not_a_goal");
  expect((await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "nope" })).status).toBe(404);
  expect((await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "salary" })).status).toBe(404);
  expect((await send(app, "GET", "/sweep?month=2026-10&toCategoryId=rent")).status).toBe(422);

  for (const source of [cardPayment, "ef", "travel"]) {
    const res = await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "travel", categoryIds: [source] });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { code: string }).code).toBe("not_sweepable");
  }
  expect((await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "travel", categoryIds: ["nope"] })).status).toBe(404);
  expect((await send(app, "POST", "/sweep", { month: "2026-10", toCategoryId: "travel", extra: 1 })).status).toBe(400);
  expect(db.select().from(schema.budgets).all()).toHaveLength(4);
});
