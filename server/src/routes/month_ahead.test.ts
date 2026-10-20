import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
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
    defaultCurrency: "INR",
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

type App = ReturnType<typeof makeApp>["app"];

async function get<T>(app: App, path: string): Promise<T> {
  const res = await app.request(path);
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}

async function send(app: App, method: string, path: string, body: unknown) {
  const res = await app.request(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
}

interface MonthAhead {
  state: string;
  fundedThrough: string | null;
  daysAhead: number;
  next: {
    month: string; startDate: string; endDate: string;
    targetsCostCents: number; neededCents: number; assignedCents: number; toGoCents: number; assignableCents: number;
  };
  expectedIncome: { cents: number | null; basisMonths: number };
}

beforeEach(() => {
  vi.useFakeTimers();
  // The calendar month is the household month; the salary landed yesterday, on 2026-10-26.
  vi.setSystemTime(new Date("2026-10-27T06:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const row = { origin: "manual", cleared: true } as const;

/** Cash 1,00,000 opening + 4,20,000 income - 50,000 October spending = 4,70,000. October's envelopes end at zero. */
function seed(db: Db, { targets = true } = {}) {
  db.insert(schema.accounts).values({ id: "bank", name: "Bank", kind: "checking", openingBalanceCents: 1_00_000_00 }).run();
  db.insert(schema.categoryGroups).values([
    { id: "g", name: "Needs", isIncome: false, sortOrder: 0 },
    { id: "inc", name: "Income", isIncome: true, sortOrder: 1 },
  ]).run();
  db.insert(schema.categories).values([
    { id: "food", groupId: "g", name: "Food", sortOrder: 0 },
    { id: "rent", groupId: "g", name: "Rent", sortOrder: 1 },
    { id: "salary", groupId: "inc", name: "Salary", sortOrder: 0 },
  ]).run();
  db.insert(schema.transactions).values([
    // July starts before the ledger's first row, so it is not a complete month of income.
    { ...row, id: "jul", accountId: "bank", categoryId: "salary", amountCents: 50_000_00, date: "2026-07-29" },
    { ...row, id: "aug", accountId: "bank", categoryId: "salary", amountCents: 80_000_00, date: "2026-08-26" },
    // A bonus month; the lower middle of two months ignores it.
    { ...row, id: "sep", accountId: "bank", categoryId: "salary", amountCents: 2_00_000_00, date: "2026-09-26" },
    { ...row, id: "oct", accountId: "bank", categoryId: "salary", amountCents: 90_000_00, date: "2026-10-26" },
    { ...row, id: "food-oct", accountId: "bank", categoryId: "food", amountCents: -20_000_00, date: "2026-10-10" },
    { ...row, id: "rent-oct", accountId: "bank", categoryId: "rent", amountCents: -30_000_00, date: "2026-10-05" },
  ]).run();
  db.insert(schema.budgets).values([
    { categoryId: "food", month: "2026-10", assignedCents: 20_000_00 },
    { categoryId: "rent", month: "2026-10", assignedCents: 30_000_00 },
  ]).run();
  if (targets) {
    db.insert(schema.categoryTargets).values([
      { categoryId: "food", kind: "monthly", behavior: "refill", amountCents: 20_000_00, updatedAt: 1 },
      { categoryId: "rent", kind: "monthly", behavior: "set_aside", amountCents: 30_000_00, updatedAt: 1 },
    ]).run();
  }
}

test("this month funded and next month not yet: state current, ahead to month end", async () => {
  const { app, db } = makeApp();
  seed(db);
  const ahead = await get<MonthAhead>(app, "/api/v1/budget/month-ahead");
  expect(ahead).toMatchObject({
    state: "current",
    fundedThrough: "2026-10-31",
    daysAhead: 4,
    next: {
      month: "2026-11", startDate: "2026-11-01", endDate: "2026-11-30",
      targetsCostCents: 50_000_00, neededCents: 50_000_00, assignedCents: 0, toGoCents: 50_000_00, assignableCents: 50_000_00,
    },
    expectedIncome: { cents: 80_000_00, basisMonths: 2 },
  });
});

test("funding next month at its targets makes the plan a month ahead and leaves this month's Ready to Assign", async () => {
  const { app, db } = makeApp();
  seed(db);
  const before = await get<{ readyToAssign: number }>(app, "/api/v1/budget/plan?month=2026-10");
  expect(before.readyToAssign).toBe(4_70_000_00);

  await send(app, "POST", "/api/v1/budget/auto-assign", { month: "2026-11", strategy: "underfunded" });

  const ahead = await get<MonthAhead>(app, "/api/v1/budget/month-ahead");
  expect(ahead).toMatchObject({
    state: "ahead",
    fundedThrough: "2026-11-30",
    daysAhead: 34,
    next: { month: "2026-11", assignedCents: 50_000_00, toGoCents: 0, assignableCents: 0 },
  });
  // Money given to November has a job, so October cannot assign it again.
  const october = await get<{ readyToAssign: number; readyToAssignParts: Record<string, number> }>(app, "/api/v1/budget/plan?month=2026-10");
  expect(october.readyToAssign).toBe(4_20_000_00);
  expect(october.readyToAssignParts).toMatchObject({ cashCents: 4_70_000_00, availableCents: 0, laterAssignedCents: 50_000_00 });
  const november = await get<{ readyToAssign: number }>(app, "/api/v1/budget/plan?month=2026-11");
  expect(november.readyToAssign).toBe(4_20_000_00);
});

test("a past month's Ready to Assign ignores assignments made after it", async () => {
  const { app, db } = makeApp();
  seed(db);
  const before = await get<{ readyToAssign: number }>(app, "/api/v1/budget/plan?month=2026-09");
  await send(app, "POST", "/api/v1/budget/auto-assign", { month: "2026-11", strategy: "underfunded" });
  const after = await get<{ readyToAssign: number }>(app, "/api/v1/budget/plan?month=2026-09");
  expect(after.readyToAssign).toBe(before.readyToAssign);
});

test("an underfunded month is behind", async () => {
  const { app, db } = makeApp();
  seed(db);
  await send(app, "POST", "/api/v1/budget/assign", { categoryId: "rent", month: "2026-10", assignedCents: 10_000_00 });
  const ahead = await get<MonthAhead>(app, "/api/v1/budget/month-ahead");
  expect(ahead).toMatchObject({ state: "behind", fundedThrough: null, daysAhead: 0 });
});

test("next month assigned with money the household does not have is not funded", async () => {
  const { app, db } = makeApp();
  seed(db);
  await send(app, "POST", "/api/v1/budget/assign", { categoryId: "food", month: "2026-11", assignedCents: 20_000_00 });
  await send(app, "POST", "/api/v1/budget/assign", { categoryId: "rent", month: "2026-11", assignedCents: 10_00_000_00 });
  const ahead = await get<MonthAhead>(app, "/api/v1/budget/month-ahead");
  expect(ahead).toMatchObject({ state: "behind", fundedThrough: null, daysAhead: 0, next: { toGoCents: 0 } });
});

test("without targets the plan cannot say whether a month is funded", async () => {
  const { app, db } = makeApp();
  seed(db, { targets: false });
  const ahead = await get<MonthAhead>(app, "/api/v1/budget/month-ahead");
  expect(ahead).toMatchObject({ state: "no_targets", fundedThrough: null, daysAhead: 0, next: { targetsCostCents: 0 } });
});

test("expected income is null before a complete month of income", async () => {
  const { app } = makeApp();
  const ahead = await get<MonthAhead>(app, "/api/v1/budget/month-ahead");
  expect(ahead.expectedIncome).toEqual({ cents: null, basisMonths: 0 });
});
