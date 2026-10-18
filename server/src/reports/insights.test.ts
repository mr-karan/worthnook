import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { seedReconciliationLedger } from "./reconciliation_ledger.ts";

/** External check: each report must match the reference figures for the reconciliation ledger to the minor unit. */

const TODAY = "2026-10-18";
const JUL_TO_OCT = "startMonth=2026-07&endMonth=2026-10";
const rupees = (value: number) => Math.round(value * 100);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00+05:30`));
});
afterEach(() => { vi.useRealTimers(); });

async function ledgerApp() {
  const db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    timezone: "Asia/Kolkata", defaultCurrency: "INR", currencyMinorDigits: 2,
    ai: { enabled: false }, rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  const app = createApp({ db, config });
  const ledger = await seedReconciliationLedger((path, init) => app.request(path, init));
  return { app, ledger };
}

type App = Awaited<ReturnType<typeof ledgerApp>>["app"];

async function get<T>(app: App, path: string): Promise<T> {
  const response = await app.request(path);
  expect(response.status, `${path}: ${response.status === 200 ? "" : await response.clone().text()}`).toBe(200);
  return await response.json() as T;
}

interface Named { name: string; spendingCents: number }
interface Breakdown {
  monthCount: number; dayCount: number; spendingCents: number;
  categories: Array<Named & { share: number | null }>;
  groups: Array<Named & { share: number | null }>;
  stats: {
    averageMonthlyCents: number; averageDailyCents: number;
    mostFrequentCategory: { name: string; transactionCount: number } | null;
    largestOutflow: { payeeName: string | null; amountCents: number } | null;
  };
}
interface Trends {
  averageCents: number;
  months: Array<{ month: string; spendingCents: number; changeFromAverageCents: number }>;
}
interface Line { cells: number[]; averageCents: number; totalCents: number }
interface IncomeExpense {
  months: Array<{ month: string }>;
  income: { rows: Array<Line & { name: string }>; totals: Line };
  expenses: { groups: Array<Line & { name: string; categories: Array<Line & { name: string }> }>; totals: Line };
  netIncome: Line;
}
interface NetWorth {
  assetsCents: number; debtsCents: number; netCents: number;
  months: Array<{ month: string; asOf: string; assetsCents: number; debtsCents: number; netCents: number; changeCents: number }>;
}
interface AgeOfMoney { days: number | null; months: Array<{ month: string; asOf: string; days: number | null }> }

test("Spending Breakdown matches the reference, Jul to Oct", async () => {
  const { app } = await ledgerApp();
  const body = await get<Breakdown>(app, `/api/v1/reports/breakdown?${JUL_TO_OCT}`);
  expect(body.spendingCents).toBe(rupees(229_897));
  expect(body.categories.map(({ name, spendingCents }) => [name, spendingCents])).toEqual([
    ["Rent", rupees(160_000)], ["Groceries", rupees(31_200)], ["Transport", rupees(13_800)],
    ["Dining", rupees(9_750)], ["Utilities", rupees(8_250)], ["Phone", rupees(2_997)],
    ["Entertainment", rupees(2_100)], ["Medical", rupees(1_800)],
  ]);
  expect(body.categories[0]!.share).toBeCloseTo(160_000 / 229_897, 10);
  expect(body.groups.map(({ name, spendingCents }) => [name, spendingCents])).toEqual([
    ["Bills", rupees(171_247)], ["Everyday", rupees(56_550)], ["Fun", rupees(2_100)],
  ]);
  expect(body.stats.mostFrequentCategory).toMatchObject({ name: "Groceries", transactionCount: 5 });
  expect(body.stats.largestOutflow).toMatchObject({ payeeName: "Landlord", amountCents: -rupees(40_000) });
  // 1,869.0813 over 123 days rounds half away from zero.
  expect([body.monthCount, body.dayCount]).toEqual([4, 123]);
  expect(body.stats.averageMonthlyCents).toBe(rupees(57_474.25));
  expect(body.stats.averageDailyCents).toBe(rupees(1_869.08));
});

test("Spending Trends matches the reference month by month", async () => {
  const { app } = await ledgerApp();
  const body = await get<Trends>(app, `/api/v1/reports/trends?${JUL_TO_OCT}`);
  expect(body.months.map(({ month, spendingCents }) => [month, spendingCents])).toEqual([
    ["2026-07", rupees(58_199)], ["2026-08", rupees(60_549)], ["2026-09", rupees(58_699)], ["2026-10", rupees(52_450)],
  ]);
  expect(body.averageCents).toBe(rupees(57_474.25));
  expect(body.months.map((month) => month.changeFromAverageCents)).toEqual(
    [58_199, 60_549, 58_699, 52_450].map((value) => rupees(value - 57_474.25)),
  );
});

test("Income v Expense matches the reference: refunds net inside the category, opening balances are not income", async () => {
  const { app } = await ledgerApp();
  const body = await get<IncomeExpense>(app, `/api/v1/reports/income-expense?${JUL_TO_OCT}`);
  expect(body.months.map((month) => month.month)).toEqual(["2026-07", "2026-08", "2026-09", "2026-10"]);
  expect(body.income.totals.cells).toEqual([150_000, 150_000, 150_000, 150_000].map(rupees));
  expect(body.income.rows.map((row) => row.name)).toEqual(["Salary"]);
  expect(body.netIncome.cells.slice(1)).toEqual([89_451, 91_301, 97_550].map(rupees));
  const everyday = body.expenses.groups.find((group) => group.name === "Everyday");
  const groceries = everyday?.categories.find((category) => category.name === "Groceries");
  expect(groceries?.cells[2]).toBe(rupees(8_100));
  expect(groceries?.totalCents).toBe(rupees(31_200));
  expect(body.expenses.totals.cells).toEqual([58_199, 60_549, 58_699, 52_450].map(rupees));
  expect(body.expenses.totals.totalCents).toBe(rupees(229_897));
  expect(body.expenses.totals.averageCents).toBe(rupees(57_474.25));
  expect(body.income.totals.totalCents).toBe(rupees(600_000));
  expect(body.netIncome.totalCents).toBe(rupees(600_000 - 229_897));
});

test("Net Worth matches the reference today", async () => {
  const { app } = await ledgerApp();
  const body = await get<NetWorth>(app, `/api/v1/reports/net-worth?${JUL_TO_OCT}`);
  expect([body.assetsCents, body.debtsCents, body.netCents]).toEqual([703_153, 81_050, 622_103].map(rupees));
  const october = body.months.at(-1);
  expect(october).toMatchObject({ month: "2026-10", asOf: TODAY, assetsCents: rupees(703_153), debtsCents: rupees(81_050), netCents: rupees(622_103) });
  // Opening balances are undated, so July starts from them (the one stated difference from the reference).
  expect(body.months.map((month) => month.netCents)).toEqual([343_801, 433_252, 524_553, 622_103].map(rupees));
  expect(body.months.map((month) => month.changeCents)).toEqual([91_801, 89_451, 91_301, 97_550].map(rupees));
});

test("Age of Money matches the reference: 71 days as of 2026-10-18", async () => {
  const { app } = await ledgerApp();
  const body = await get<AgeOfMoney>(app, `/api/v1/reports/age-of-money?${JUL_TO_OCT}`);
  expect(body.days).toBe(71);
  expect(body.months.at(-1)).toEqual({ month: "2026-10", asOf: TODAY, days: 71 });
  expect(body.months.map((month) => month.asOf)).toEqual(["2026-07-31", "2026-08-31", "2026-09-30", TODAY]);
});

test("filters narrow every figure and agree with /reports/period", async () => {
  const { app, ledger } = await ledgerApp();
  const card = await get<Breakdown>(app, `/api/v1/reports/breakdown?${JUL_TO_OCT}&accountId=${ledger.regaliaAccountId}`);
  expect(card.spendingCents).toBe(rupees(31_200 + 9_750 + 2_100));
  const period = await get<{ spendingCents: number }>(app, "/api/v1/reports/period?startDate=2026-07-01&endDate=2026-10-31");
  const all = await get<Breakdown>(app, `/api/v1/reports/breakdown?${JUL_TO_OCT}`);
  expect(all.spendingCents).toBe(period.spendingCents);
  const groceries = await get<Breakdown>(app,
    `/api/v1/reports/breakdown?${JUL_TO_OCT}&categoryId=${ledger.categoryIds.Groceries}&categoryId=${ledger.categoryIds.Rent}`);
  expect(groceries.categories.map((row) => row.name)).toEqual(["Rent", "Groceries"]);
  expect(groceries.spendingCents).toBe(rupees(191_200));
  const salaryOnly = await get<NetWorth>(app, `/api/v1/reports/net-worth?${JUL_TO_OCT}&accountId=${ledger.salaryAccountId}`);
  expect([salaryOnly.assetsCents, salaryOnly.debtsCents]).toEqual([rupees(703_153), 0]);
});

test("insights queries are strict and bounded", async () => {
  const { app } = await ledgerApp();
  for (const path of ["breakdown", "trends", "income-expense", "net-worth", "age-of-money"]) {
    const unknown = await app.request(`/api/v1/reports/${path}?${JUL_TO_OCT}&colour=teal`);
    expect(unknown.status, path).toBe(400);
    expect(await unknown.text(), path).toContain("colour");
    const reversed = await app.request(`/api/v1/reports/${path}?startMonth=2026-10&endMonth=2026-07`);
    expect(reversed.status, path).toBe(400);
    const badMonth = await app.request(`/api/v1/reports/${path}?startMonth=2026-13`);
    expect(badMonth.status, path).toBe(400);
  }
  const net = await app.request(`/api/v1/reports/net-worth?${JUL_TO_OCT}&categoryId=x`);
  expect(net.status).toBe(400);
});

test("an omitted start month reads from the first recorded month", async () => {
  const { app } = await ledgerApp();
  const body = await get<Breakdown & { startMonth: string; endMonth: string }>(app, "/api/v1/reports/breakdown");
  expect([body.startMonth, body.endMonth, body.spendingCents]).toEqual(["2026-07", "2026-10", rupees(229_897)]);
});
