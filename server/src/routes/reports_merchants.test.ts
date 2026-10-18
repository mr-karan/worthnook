import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

const START = "2026-06-01";
const END = "2026-06-30";

interface MerchantsReport {
  spendingCents: number;
  merchantSpendingCents: number;
  merchants: Array<{ payeeName: string | null; spendingCents: number; count: number; share: number; isNew: boolean }>;
  otherMerchants: { spendingCents: number; count: number; payeeCount: number; newPayeeCount: number; share: number };
  netCredits: Array<{ payeeName: string | null; creditCents: number; count: number; isNew: boolean }>;
}

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, timezone: "UTC" } as unknown as AppConfig;
  db.insert(schema.accounts).values([{ id: "a1", name: "Checking" }, { id: "a2", name: "Savings" }]).run();
  db.insert(schema.categoryGroups).values([
    { id: "g1", name: "Needs" }, { id: "g2", name: "Earnings", isIncome: true },
  ]).run();
  db.insert(schema.categories).values([
    { id: "food", name: "Food", groupId: "g1" }, { id: "salary", name: "Salary", groupId: "g2" },
  ]).run();
  return { app: createApp({ db, config }), db };
}

function seed(db: ReturnType<typeof makeApp>["db"]) {
  const row = (id: string, date: string, amountCents: number, payeeName: string | null,
    extra: Partial<typeof schema.transactions.$inferInsert> = {}) =>
    ({ id, accountId: "a1", date, amountCents, payeeName, categoryId: "food", ...extra });
  db.insert(schema.transactions).values([
    // Twelve charged payees so two fold into "Other merchants".
    ...Array.from({ length: 12 }, (_, index) =>
      row(`shop-${index}`, "2026-06-10", -(index + 1) * 100_00, `Shop ${String(index).padStart(2, "0")}`)),
    row("shop-11-again", "2026-06-11", -50_00, "Shop 11"),
    // Shop 00 and Shop 05 were seen before; the rest are new.
    row("shop-0-may", "2026-05-20", -10_00, "Shop 00"),
    row("shop-5-may", "2026-05-20", -10_00, "Shop 05"),
    // A refund inside a charged payee nets against it.
    row("shop-11-refund", "2026-06-12", 25_00, "Shop 11"),
    // A payee whose refund exceeds its charge is a net credit.
    row("return-charge", "2026-06-05", -40_00, "Returns"),
    row("return-refund", "2026-06-15", 90_00, "Returns"),
    row("return-may", "2026-05-02", -5_00, "Returns"),
    // A refund with no charge at all this window, from a new payee.
    row("gift-refund", "2026-06-16", 30_00, "Gift shop"),
    row("no-payee", "2026-06-17", -15_00, null),
    row("income", "2026-06-01", 50_000_00, "Employer", { categoryId: "salary" }),
    row("transfer-out", "2026-06-15", -5_000_00, "Shop 04", { categoryId: null, transferGroupId: "tg", transferAccountId: "a2" }),
    { ...row("transfer-in", "2026-06-15", 5_000_00, "Shop 04", { categoryId: null, transferGroupId: "tg", transferAccountId: "a1" }), accountId: "a2" },
    row("reconcile", "2026-06-22", -77_00, "Adjustment", { origin: "reconcile", categoryId: null }),
    row("july", "2026-07-01", -1_000_00, "Shop 00"),
  ]).run();
}

async function merchants(app: ReturnType<typeof makeApp>["app"]): Promise<MerchantsReport> {
  const response = await app.request(`/api/v1/reports/merchants?startDate=${START}&endDate=${END}`);
  expect(response.status).toBe(200);
  return await response.json() as MerchantsReport;
}

test("top payees, the folded remainder and net credits re-sum to periodFlows spending", async () => {
  const { app, db } = makeApp();
  seed(db);
  const report = await merchants(app);
  const overview = await (await app.request(`/api/v1/overview?period=month&asOf=${END}`)).json() as { flows: { spendingCents: number } };

  expect(report.spendingCents).toBe(overview.flows.spendingCents);
  const topCents = report.merchants.reduce((total, row) => total + row.spendingCents, 0);
  const creditCents = report.netCredits.reduce((total, row) => total + row.creditCents, 0);
  expect(topCents + report.otherMerchants.spendingCents - creditCents).toBe(report.spendingCents);
  expect(report.merchantSpendingCents).toBe(topCents + report.otherMerchants.spendingCents);

  expect(report.merchants).toHaveLength(10);
  expect(report.merchants[0]).toMatchObject({ payeeName: "Shop 11", spendingCents: 1_200_00 + 50_00 - 25_00, count: 3 });
  expect(report.merchants.find((row) => row.payeeName === "Shop 03")?.spendingCents).toBe(400_00);
  expect(report.merchants.some((row) => row.payeeName === "Adjustment" || row.payeeName === "Employer")).toBe(false);
  expect(report.otherMerchants).toMatchObject({ payeeCount: 3, count: 3, spendingCents: 200_00 + 100_00 + 15_00, newPayeeCount: 2 });
  const shares = report.merchants.reduce((total, row) => total + row.share, 0) + report.otherMerchants.share;
  expect(shares).toBeCloseTo(1, 10);

  expect(report.netCredits).toEqual([
    { payeeName: "Gift shop", creditCents: 30_00, count: 1, isNew: true },
    { payeeName: "Returns", creditCents: 50_00, count: 2, isNew: false },
  ]);
});

test("isNew marks payees with no spending before the window", async () => {
  const { app, db } = makeApp();
  seed(db);
  const report = await merchants(app);
  const known = report.merchants.filter((row) => !row.isNew).map((row) => row.payeeName);
  // Shop 00 falls into Other; Shop 05 is the only known payee among the top ten.
  expect(known).toEqual(["Shop 05"]);
});

test("merchants validates its window and rejects unknown keys", async () => {
  const { app } = makeApp();
  const reversed = await app.request("/api/v1/reports/merchants?startDate=2026-06-30&endDate=2026-06-01");
  expect(reversed.status).toBe(400);
  expect(await reversed.json()).toMatchObject({ code: "invalid_period" });
  const unknown = await app.request(`/api/v1/reports/merchants?startDate=${START}&endDate=${END}&payee=x`);
  expect(unknown.status).toBe(400);
  expect(await unknown.json()).toMatchObject({ code: "validation_failed" });
  const empty = await merchants(app);
  expect(empty).toMatchObject({
    spendingCents: 0, merchantSpendingCents: 0, merchants: [], netCredits: [],
    otherMerchants: { spendingCents: 0, count: 0, payeeCount: 0, newPayeeCount: 0, share: 0 },
  });
});
