import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

/**
 * Overview and Reports share one spending definition: gross minus refunds, refunds excluded from income.
 * Summary is a raw sign split for its webapp callers, so it reconciles by arithmetic, not equality.
 */

const START = "2026-06-01";
const END = "2026-06-30";

const SPEND = -10_000_00;
const REFUND = 2_000_00;
const INCOME = 50_000_00;
const TRANSFER = -5_000_00;
const BASKET_FOOD = -1_000_00;
const BASKET_FUEL = -500_00;
const BASKET_TOTAL = BASKET_FOOD + BASKET_FUEL;
const RECONCILE = -77_00;

const GROSS = -(SPEND + BASKET_TOTAL);
const REFUNDS = REFUND;
const SPENDING = GROSS - REFUNDS;
const NET = INCOME - SPENDING;

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
    timezone: "UTC",
    defaultCurrency: "INR",
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

test("reports reject invalid ranges while internal database errors stay 500", async () => {
  const { app } = makeApp();
  const badDate = await app.request("/api/v1/reports/period?startDate=2026-02-30&endDate=2026-03-01");
  expect(badDate.status).toBe(400);
  expect(await badDate.json()).toMatchObject({ code: "invalid_period" });
  const badMonth = await app.request("/api/v1/reports/history?endMonth=2026-13");
  expect(badMonth.status).toBe(400);
  expect(await badMonth.json()).toMatchObject({ code: "validation_failed" });

  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const broken = createApp({ db, config: {
    timezone: "UTC", ai: { enabled: false }, rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig });
  sqlite.close();
  for (const path of [
    "/api/v1/reports/period?startDate=2026-03-01&endDate=2026-03-02",
    "/api/v1/reports/history?months=1&endMonth=2026-03",
  ]) {
    const response = await broken.request(path);
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: "internal_error" });
  }
});
test("daily report windows share a 731-day cap", async () => {
  const { app } = makeApp();
  const capped = "startDate=2024-01-01&endDate=2025-12-31";
  const tooWide = "startDate=2024-01-01&endDate=2026-01-01";
  const within = await app.request(`/api/v1/reports/period?${capped}`);
  expect(within.status).toBe(200);
  expect((await within.json() as { days: unknown[] }).days).toHaveLength(731);

  for (const route of ["period", "merchants"]) {
    const response = await app.request(`/api/v1/reports/${route}?${tooWide}`);
    expect(response.status, route).toBe(400);
    expect(await response.json(), route).toMatchObject({ code: "invalid_period" });
  }
});

test("history defaults to household month at the IST boundary", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = { timezone: "Asia/Kolkata", ai: { enabled: false }, rateLimit: { aiPerMinute: 0 } } as unknown as AppConfig;
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-09-30T19:00:00Z"));
    const response = await createApp({ db, config }).request("/api/v1/reports/history?months=1");
    expect(response.status).toBe(200);
    const history = await response.json() as Array<{ month: string }>;
    expect(history.map((row) => row.month)).toEqual(["2026-10"]);
  } finally {
    vi.useRealTimers();
  }
});

function seed(db: ReturnType<typeof makeApp>["db"]) {
  db.insert(schema.accounts).values([
    { id: "a1", name: "Checking" },
    { id: "a2", name: "Savings" },
  ]).run();
  db.insert(schema.categoryGroups).values([
    { id: "g1", name: "Needs" },
    { id: "g2", name: "Earnings", isIncome: true },
  ]).run();
  db.insert(schema.categories).values([
    { id: "food", name: "Food", groupId: "g1" },
    { id: "fuel", name: "Fuel", groupId: "g1" },
    { id: "salary", name: "Salary", groupId: "g2" },
  ]).run();
  db.insert(schema.transactions).values([
    { id: "spend", accountId: "a1", amountCents: SPEND, date: "2026-06-10", categoryId: "food", payeeName: "Market" },
    // A positive amount in an EXPENSE category. Not income: a refund.
    { id: "refund", accountId: "a1", amountCents: REFUND, date: "2026-06-14", categoryId: "food", payeeName: "Market" },
    { id: "income", accountId: "a1", amountCents: INCOME, date: "2026-06-01", categoryId: "salary", payeeName: "Employer" },
    { id: "transfer-out", accountId: "a1", amountCents: TRANSFER, date: "2026-06-15", transferGroupId: "tg", transferAccountId: "a2" },
    { id: "transfer-in", accountId: "a2", amountCents: -TRANSFER, date: "2026-06-15", transferGroupId: "tg", transferAccountId: "a1" },
    { id: "reconcile", accountId: "a1", amountCents: RECONCILE, date: "2026-06-22", origin: "reconcile" },
    { id: "basket-food", accountId: "a1", amountCents: BASKET_FOOD, date: "2026-06-20", categoryId: "food", payeeName: "Supermarket" },
    { id: "basket-fuel", accountId: "a1", amountCents: BASKET_FUEL, date: "2026-06-20", categoryId: "fuel", payeeName: "Supermarket" },
  ]).run();
}

async function json(app: ReturnType<typeof makeApp>["app"], path: string): Promise<any> {
  const response = await app.request(path);
  expect(response.status, path).toBe(200);
  return await response.json();
}

test("overview and both reports endpoints agree about spending across a month with a refund", async () => {
  const { app, db } = makeApp();
  seed(db);

  const overview = await json(app, `/api/v1/overview?period=month&asOf=${END}`);
  const period = await json(app, `/api/v1/reports/period?startDate=${START}&endDate=${END}`);
  const history = await json(app, "/api/v1/reports/history?months=1&endMonth=2026-06");

  // The window each endpoint read, so a disagreement cannot be a date-range artefact.
  expect(overview.period.startDate).toBe(START);
  expect(overview.period.endDate).toBe(END);
  expect(period.startDate).toBe(START);
  expect(period.endDate).toBe(END);
  expect(history).toHaveLength(1);
  expect(history[0].month).toBe("2026-06");

  expect(overview.flows).toMatchObject({
    grossCents: GROSS,
    refundsCents: REFUNDS,
    spendingCents: SPENDING,
    incomeCents: INCOME,
  });

  expect(period.grossCents).toBe(overview.flows.grossCents);
  expect(period.refundsCents).toBe(overview.flows.refundsCents);
  expect(period.spendingCents).toBe(overview.flows.spendingCents);
  expect(period.incomeCents).toBe(overview.flows.incomeCents);
  expect(period.netCents).toBe(NET);

  expect(history[0].spendingCents).toBe(overview.flows.spendingCents);
  expect(history[0].refundsCents).toBe(overview.flows.refundsCents);
  expect(history[0].incomeCents).toBe(overview.flows.incomeCents);

  // The breakdowns are the same money seen three ways, so each must re-sum to the headline.
  const sum = (rows: Array<{ spendingCents: number }>) => rows.reduce((total, row) => total + row.spendingCents, 0);
  expect(sum(period.days)).toBe(SPENDING);
  expect(sum(period.categories)).toBe(SPENDING);
  expect(sum(period.payees)).toBe(SPENDING);
  expect(overview.categories.reduce((total: number, row: { cents: number }) => total + row.cents, 0)
    + overview.otherCategoryCents).toBe(SPENDING);
});

test("a refund lands on its own day and reduces its own category, never as income", async () => {
  const { app, db } = makeApp();
  seed(db);
  const period = await json(app, `/api/v1/reports/period?startDate=${START}&endDate=${END}`);

  const refundDay = period.days.find((row: { date: string }) => row.date === "2026-06-14");
  expect(refundDay.spendingCents).toBe(-REFUND);

  const food = period.categories.find((row: { categoryId: string | null }) => row.categoryId === "food");
  expect(food.spendingCents).toBe(-(SPEND + BASKET_FOOD) - REFUND);

  expect(period.incomeCents).toBe(INCOME);
});

test("non-ordinary rows stay out of every reports total", async () => {
  const { app, db } = makeApp();
  seed(db);
  const period = await json(app, `/api/v1/reports/period?startDate=${START}&endDate=${END}`);

  expect(period.payees.map((row: { payeeName: string | null }) => row.payeeName).filter(Boolean).sort())
    .toEqual(["Market", "Supermarket"]);
  expect(period.spendingCents).toBe(SPENDING);
  expect(period.categories.map((row: { categoryId: string | null }) => row.categoryId).sort())
    .toEqual(["food", "fuel"]);
});

test("history returns requested calendar months", async () => {
  const { app } = makeApp();
  const response = await app.request("/api/v1/reports/history?months=3&endMonth=2026-06");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual([
    { month: "2026-04", startDate: "2026-04-01", endDate: "2026-04-30", incomeCents: 0, refundsCents: 0, spendingCents: 0 },
    { month: "2026-05", startDate: "2026-05-01", endDate: "2026-05-31", incomeCents: 0, refundsCents: 0, spendingCents: 0 },
    { month: "2026-06", startDate: "2026-06-01", endDate: "2026-06-30", incomeCents: 0, refundsCents: 0, spendingCents: 0 },
  ]);
});

/** The mirror of the refund case: an employer claws back salary, a NEGATIVE amount in an INCOME category. Reported income must fall by it, and it must not surface as spending nobody did. */
const REVERSAL = -20_000_00;

function seedReversal(db: ReturnType<typeof makeApp>["db"]) {
  db.insert(schema.transactions).values({
    id: "reversal", accountId: "a1", amountCents: REVERSAL, date: "2026-06-18",
    categoryId: "salary", payeeName: "Employer",
  }).run();
}

test("a salary reversal reduces income and is never spending", async () => {
  const { app, db } = makeApp();
  seed(db);
  seedReversal(db);

  const overview = await json(app, `/api/v1/overview?period=month&asOf=${END}`);
  const period = await json(app, `/api/v1/reports/period?startDate=${START}&endDate=${END}`);
  const history = await json(app, "/api/v1/reports/history?months=1&endMonth=2026-06");

  expect(overview.flows).toMatchObject({
    grossCents: GROSS,
    refundsCents: REFUNDS,
    spendingCents: SPENDING,
    incomeCents: INCOME + REVERSAL,
  });
  expect(period.grossCents).toBe(overview.flows.grossCents);
  expect(period.refundsCents).toBe(overview.flows.refundsCents);
  expect(period.spendingCents).toBe(overview.flows.spendingCents);
  expect(period.incomeCents).toBe(overview.flows.incomeCents);
  expect(period.netCents).toBe(INCOME + REVERSAL - SPENDING);
  expect(history[0]).toMatchObject({
    incomeCents: overview.flows.incomeCents,
    refundsCents: overview.flows.refundsCents,
    spendingCents: overview.flows.spendingCents,
  });

  // Not on its own day, not against the Employer, not in a category row.
  expect(period.days.find((row: { date: string }) => row.date === "2026-06-18"))
    .toMatchObject({ spendingCents: 0, count: 0 });
  expect(period.payees.map((row: { payeeName: string | null }) => row.payeeName).filter(Boolean).sort())
    .toEqual(["Market", "Supermarket"]);
  expect(period.categories.map((row: { categoryId: string | null }) => row.categoryId).sort())
    .toEqual(["food", "fuel"]);
  const sum = (rows: Array<{ spendingCents: number }>) => rows.reduce((total, row) => total + row.spendingCents, 0);
  expect(sum(period.days)).toBe(SPENDING);
  expect(sum(period.categories)).toBe(SPENDING);
  expect(sum(period.payees)).toBe(SPENDING);
  expect(overview.categories.reduce((total: number, row: { cents: number }) => total + row.cents, 0)
    + overview.otherCategoryCents).toBe(SPENDING);
});

