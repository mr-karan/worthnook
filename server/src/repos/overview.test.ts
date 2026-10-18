import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { searchTransactions } from "../transactions/search.ts";
import { computeOverview, computeOverviewComparison, periodFlows } from "./overview.ts";
import { overviewPeriod } from "./overview_period.ts";
import { memoryDatabase } from "../db/test_database.ts";

const databases: Database[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
const date = "2026-08-30";
const startDate = "2026-08-26";
const endDate = "2026-09-05";

function fixture() {
  const sqlite = memoryDatabase();
  databases.push(sqlite);
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  for (const [id, kind] of [["bank", "checking"], ["card", "credit_card"]]) {
    db.insert(schema.accounts).values({ id: id!, name: id!, kind: kind!, createdAt: 1 }).run();
  }
  db.insert(schema.categoryGroups).values([
    { id: "expenses", name: "Expenses", isIncome: false },
    { id: "income", name: "Income", isIncome: true },
  ]).run();
  db.insert(schema.categories).values([
    { id: "food", name: "Food", groupId: "expenses" },
    { id: "travel", name: "Travel", groupId: "expenses" },
    { id: "salary", name: "Salary", groupId: "income" },
  ]).run();
  const add = (id: string, amountCents: number, extra: Partial<typeof schema.transactions.$inferInsert> = {}) => {
    db.insert(schema.transactions).values({ id, accountId: "bank", amountCents, date, createdAt: 1, updatedAt: 1, ...extra }).run();
  };
  return { db, add };
}

test("actuals need no budget; refunds are spending reductions and evidence re-adds exactly", () => {
  const { db, add } = fixture();
  add("expense", -10000, { categoryId: "food" });
  add("refund", 2000, { categoryId: "food" });
  add("salary", 50000, { categoryId: "salary" });
  add("adjustment", 3000, { origin: "reconcile" });
  add("card-out", -5000, { transferGroupId: "payment", transferAccountId: "card" });
  add("card-in", 5000, { accountId: "card", transferGroupId: "payment", transferAccountId: "bank" });
  add("future", -999999, { date: "2026-09-06" });
  const result = computeOverview(db, startDate, endDate);
  expect(result.flows).toEqual({ grossCents: 10000, refundsCents: 2000, spendingCents: 8000, incomeCents: 50000,
    unclassifiedInflowCents: 0, transfersCents: 0, repaymentsCents: 5000 });
  expect(result.categories).toEqual([{ categoryId: "food", name: "Food", cents: 8000 }]);
  for (const [metric, cents] of [["spending", -8000], ["income", 50000], ["refunds", 2000], ["repayments", -5000]] as const) {
    const evidence = searchTransactions(db, { startDate, endDate, metric });
    expect(evidence.transactions.reduce((sum, row) => sum + row.amountCents, 0)).toBe(cents);
  }
  expect(result.recentActivity.length).toBeLessThanOrEqual(5);
});

test("register and account totals agree with refund-aware period flows across transfers", async () => {
  const { db, add } = fixture();
  add("expense", -10000, { categoryId: "food" });
  add("refund", 2000, { categoryId: "food" });
  add("salary", 50000, { categoryId: "salary" });
  add("adjustment", 3000, { origin: "reconcile" });
  add("card-out", -5000, { transferGroupId: "payment", transferAccountId: "card" });
  add("card-in", 5000, { accountId: "card", transferGroupId: "payment", transferAccountId: "bank" });
  add("outside", -9000, { categoryId: "food", date: "2026-09-06" });
  const app = createApp({ db, config: {
    ai: { enabled: false }, rateLimit: { aiPerMinute: 0 },
    defaultCurrency: "INR", currencyMinorDigits: 2, timezone: "Asia/Kolkata",
  } as unknown as AppConfig });
  const request = async (params: Record<string, string>) => {
    const response = await app.request(`/api/v1/transactions/search?${new URLSearchParams({
      startDate, endDate, limit: "1", ...params,
    })}`);
    expect(response.status).toBe(200);
    return await response.json() as { transactions: Array<{ id: string }>; totals: Record<string, unknown> | Array<Record<string, unknown>> };
  };

  const register = await request({ totals: "register" });
  expect(register.transactions).toHaveLength(1);
  expect(register.totals).toMatchObject({
    inflowCents: 57000, outflowCents: -15000, netCents: 42000,
    entryCount: 6, uncategorizedCount: 0,
    groupNets: [{ key: date, netCents: 42000 }],
  });
  const spending = await request({ totals: "register", metric: "spending" });
  expect(spending.totals).toMatchObject({
    inflowCents: 2000, outflowCents: -10000, netCents: -8000,
    metricCents: periodFlows(db, startDate, endDate).flows.spendingCents,
    entryCount: 2,
  });
  const filtered = await request({ totals: "register", accountId: "bank", categoryId: "food", limit: "20" });
  expect(filtered.totals).toMatchObject({
    inflowCents: 2000, outflowCents: -10000, netCents: -8000,
    entryCount: 2,
  });
  expect(filtered.transactions.map((row) => row.id).sort()).toEqual(["expense", "refund"]);
  const spend = await request({ totals: "register", filterFlow: "spend" });
  expect(spend.totals).toMatchObject({
    inflowCents: 2000, outflowCents: -10000, netCents: -8000, entryCount: 2,
  });
  const monthly = await request({ totals: "register", filterGrouping: "month", accountId: "bank" });
  expect(monthly.totals).toMatchObject({ groupNets: [{ key: "2026-08", netCents: 37000 }] });
  const accounts = await request({ totals: "accounts" });
  expect(accounts.totals).toEqual([
    { accountId: "bank", entries: 5, spentCents: periodFlows(db, startDate, endDate, { accountIds: ["bank"] }).flows.spendingCents },
    { accountId: "card", entries: 1, spentCents: 0 },
  ]);
});

test("uncategorised count agrees with its filter, excluding adjustments and transfers", () => {
  const { db, add } = fixture();
  add("ordinary", -1000);
  add("adjustment", -2000, { origin: "reconcile" });
  add("transfer-out", -3000, { transferGroupId: "pair", transferAccountId: "card" });
  add("transfer-in", 3000, { accountId: "card", transferGroupId: "pair", transferAccountId: "bank" });
  expect(searchTransactions(db, { startDate, endDate, totals: "register" }).totals)
    .toMatchObject({ uncategorizedCount: 1 });
  expect(searchTransactions(db, { startDate, endDate, uncategorised: "true" })
    .transactions.map((row) => row.id)).toEqual(["ordinary"]);
});

test("spending includes refunds but not income-category reversals", () => {
  const { db, add } = fixture();
  add("expense", -1000, { categoryId: "food" });
  add("refund", 300, { categoryId: "food" });
  add("salary-reversal", -800, { categoryId: "salary" });
  expect(searchTransactions(db, { startDate, endDate, filterFlow: "spend" })
    .transactions.map((row) => row.id).sort()).toEqual(["expense", "refund"]);
  expect(searchTransactions(db, { startDate, endDate, filterFlow: "spend",
    totals: "register" }).totals).toMatchObject({ netCents: -700 });
});

test("mixed inflows count once", () => {
  const { db, add } = fixture();
  add("food-part", -4000, { categoryId: "food" });
  add("travel-part", -2000, { categoryId: "travel" });
  add("income-part", 5000, { categoryId: "salary" });
  add("refund-part", 2000, { categoryId: "food" });
  add("member", -1000, { categoryId: "food" });
  const result = computeOverview(db, startDate, endDate);
  expect(result.flows.spendingCents).toBe(5000);
  expect(result.flows.incomeCents).toBe(5000);
  expect(result.categories.reduce((sum, c) => sum + c.cents, result.otherCategoryCents)).toBe(5000);
  const evidence = searchTransactions(db, { startDate, endDate, metric: "spending", categoryIds: ["food"] });
  expect(evidence.transactions.map((row) => row.id).sort()).toEqual(["food-part", "member", "refund-part"]);
  expect(evidence.transactions.reduce((sum, row) => sum + row.amountCents, 0)).toBe(-3000);
});

test("refund-only and archived history remain honest", () => {
  const { db, add } = fixture();
  add("spend", -6000, { categoryId: "food" });
  expect(computeOverview(db, startDate, endDate).flows.spendingCents).toBe(6000);
  add("refund", 10000, { categoryId: "travel" });
  expect(computeOverview(db, startDate, endDate).flows.spendingCents).toBe(-4000);
  db.update(schema.accounts).set({ archived: true }).run();
  expect(computeOverview(db, startDate, endDate).flows.spendingCents).toBe(-4000);
  expect(() => searchTransactions(db, { metric: "unknown" })).toThrow("supported Activity metric");
});

test("evidence remains cursor-complete and the summary remains bounded", () => {
  const { db, add } = fixture();
  for (let i = 0; i < 205; i++) add(`expense-${i}`, -100, { categoryId: "food" });
  const first = searchTransactions(db, { startDate, endDate, metric: "spending", limit: "200" });
  const last = searchTransactions(db, { startDate, endDate, metric: "spending", limit: "200", cursor: first.nextCursor! });
  expect(first.transactions.length + last.transactions.length).toBe(205);
  expect(last.nextCursor).toBeNull();
  expect(computeOverview(db, startDate, endDate).flows.spendingCents).toBe(20500);
});

test("empty actuals are zero but an unsafe amount is not rounded into a figure", () => {
  const { db, add } = fixture();
  expect(computeOverview(db, startDate, endDate).flows.spendingCents).toBe(0);
  add("large", -Number.MAX_SAFE_INTEGER);
  add("extra", -10);
  expect(() => computeOverview(db, startDate, endDate)).toThrow("safe integer range");
});

test("Overview route uses configured dates without a planning snapshot and validates real dates", async () => {
  const { db, add } = fixture();
  db.insert(schema.settings).values({ id: "household", currencyCode: "INR", salaryDay: 26 }).run();
  add("expense", -1000);
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 },
    defaultCurrency: "INR", currencyMinorDigits: 2, timezone: "Asia/Kolkata" } as unknown as AppConfig;
  const app = createApp({ db, config });
  const response = await app.request(`/api/v1/overview?asOf=${endDate}`);
  expect(response.status).toBe(200);
  const body = await response.json() as { period: unknown };
  expect(body.period).toMatchObject({ startDate, endDate, cycleEnd: "2026-09-25", salaryDay: 26 });
  expect((await app.request("/api/v1/overview?asOf=2026-02-30")).status).toBe(400);
  expect((await app.request("/api/v1/overview?asOf=2099-01-01")).status).toBe(400);
  expect((await app.request("/api/v1/overview?period=invalid")).status).toBe(400);
  const month = await app.request(`/api/v1/overview?asOf=${endDate}&period=month`);
  expect(month.status).toBe(200);
  expect(await month.json()).toMatchObject({ period: { kind: "month", startDate: "2026-08-26" }, flows: { spendingCents: 1000 } });
});

test("comparison uses refund-aware contributions and exact evidence on both sides", () => {
  const { db, add } = fixture();
  const priorDate = "2026-07-30";
  add("prior-food", -4000, { date: priorDate, categoryId: "food" });
  add("prior-travel", -2000, { date: priorDate, categoryId: "travel" });
  add("prior-refund", 2000, { date: priorDate, categoryId: "food" });
  add("prior-card", -9999, { date: priorDate, transferGroupId: "payment", transferAccountId: "card" });
  add("prior-adjustment", -9999, { date: priorDate, origin: "reconcile" });
  add("prior-too-late", -9999, { date: "2026-08-06" });
  add("refund-now", 2000, { categoryId: "food" });
  const period = overviewPeriod(endDate, endDate, "month", 26);
  const comparison = computeOverviewComparison(db, period);
  expect(comparison).toEqual({ available: true, currentSpendingCents: -2000, previousSpendingCents: 4000, deltaCents: -6000 });
  for (const [window, cents] of [[period.comparison.current, -2000], [period.comparison.previous, 4000]] as const) {
    const rows = searchTransactions(db, { ...window, metric: "spending" }).transactions;
    expect(-rows.reduce((sum, row) => sum + row.amountCents, 0)).toBe(cents);
  }
});

test("absent comparison evidence is not a saving; a genuine net-zero baseline is valid", () => {
  const { db, add } = fixture();
  const period = overviewPeriod(endDate, endDate, "month", 26);
  add("expense", -1000);
  expect(computeOverviewComparison(db, period)).toMatchObject({ previousSpendingCents: 0, deltaCents: null });
  add("prior-expense", -2000, { date: "2026-07-30", categoryId: "food" });
  add("prior-refund", 2000, { date: "2026-07-30", categoryId: "food" });
  expect(computeOverviewComparison(db, period)).toMatchObject({ previousSpendingCents: 0, deltaCents: 1000 });
});

test("unsafe historical totals do not erase current actuals", () => {
  const { db, add } = fixture();
  add("expense", -1000);
  add("prior-large", -Number.MAX_SAFE_INTEGER, { date: "2026-07-30" });
  add("prior-extra", -10, { date: "2026-07-30" });
  expect(computeOverviewComparison(db, overviewPeriod(endDate, endDate, "month", 26))).toMatchObject({ available: false });
  expect(computeOverview(db, startDate, endDate).flows.spendingCents).toBe(1000);
});

test("a reversal in an income category reduces income and is never spending", () => {
  const { db, add } = fixture();
  add("expense", -10000, { categoryId: "food" });
  add("refund", 2000, { categoryId: "food" });
  add("salary", 50000, { categoryId: "salary" });
  // A negative amount in an income category is a clawback, not spending.
  add("clawback", -20000, { categoryId: "salary" });
  // An uncategorised outflow stays gross spending so unknown money is not swallowed.
  add("uncategorised-out", -1500);
  const result = computeOverview(db, startDate, endDate);
  expect(result.flows).toEqual({ grossCents: 11500, refundsCents: 2000, spendingCents: 9500, incomeCents: 30000,
    unclassifiedInflowCents: 0, transfersCents: 0, repaymentsCents: 0 });
  expect(result.categories).toEqual([
    { categoryId: "food", name: "Food", cents: 8000 },
    { categoryId: null, name: "Uncategorised", cents: 1500 },
  ]);
  expect(result.otherCategoryCents).toBe(0);
  // Drill-downs agree: income evidence re-adds to incomeCents, and spending evidence omits the clawback.
  const income = searchTransactions(db, { startDate, endDate, metric: "income" });
  expect(income.transactions.map((row) => row.id).sort()).toEqual(["clawback", "salary"]);
  expect(income.transactions.reduce((sum, row) => sum + row.amountCents, 0)).toBe(30000);
  const spending = searchTransactions(db, { startDate, endDate, metric: "spending" });
  expect(spending.transactions.map((row) => row.id).sort()).toEqual(["expense", "refund", "uncategorised-out"]);
  expect(spending.transactions.reduce((sum, row) => sum + row.amountCents, 0)).toBe(-9500);
});
