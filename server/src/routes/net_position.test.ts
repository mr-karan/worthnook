import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { netPositionResponse } from "./net_position.ts";

/** A tracking account feeds net position only: no flow, spending, plan or Ready to Assign figure moves with it. */

const TODAY = "2026-06-20";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = { timezone: "UTC", ai: { enabled: false }, rateLimit: { aiPerMinute: 0 } } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00Z`));
});
afterEach(() => { vi.useRealTimers(); });

type App = ReturnType<typeof makeApp>["app"];

async function send(app: App, method: string, path: string, body: unknown) {
  return app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

async function json(app: App, path: string): Promise<unknown> {
  const response = await app.request(path);
  expect(response.status, path).toBe(200);
  return response.json();
}

function seed(db: ReturnType<typeof makeApp>["db"]) {
  db.insert(schema.categoryGroups).values({ id: "g", name: "Needs" }).run();
  db.insert(schema.categories).values({ id: "food", name: "Food", groupId: "g" }).run();
  db.insert(schema.accounts).values([
    { id: "bank", name: "Bank", kind: "savings", openingBalanceCents: 100_000_00, sortOrder: 1 },
    { id: "card", name: "Card", kind: "credit_card" },
    { id: "loan", name: "Car loan", kind: "loan", onBudget: false, openingBalanceCents: -3_00_000_00 },
    { id: "invest", name: "Brokerage", kind: "savings", onBudget: false, openingBalanceCents: 7_00_000_00 },
    { id: "old", name: "Closed", kind: "checking", archived: true, openingBalanceCents: 9_00 },
  ]).run();
  db.insert(schema.transactions).values([
    { id: "may-food", accountId: "card", categoryId: "food", amountCents: -2_000_00, date: "2026-05-12" },
    { id: "jun-food", accountId: "bank", categoryId: "food", amountCents: -1_000_00, date: "2026-06-03" },
  ]).run();
  db.insert(schema.budgets).values({ categoryId: "food", month: "2026-06", assignedCents: 5_000_00 }).run();
}

/** Every figure but the recent-activity listing, which shows a balance update like any row; only totals must ignore it. */
async function aggregates(app: App) {
  const { recentActivity: _listing, ...overview } = await json(app, "/api/v1/overview?period=month&asOf=2026-06-20") as Record<string, unknown>;
  return {
    overview,
    period: await json(app, "/api/v1/reports/period?startDate=2026-05-01&endDate=2026-06-30"),
    plan: await json(app, "/api/v1/budget/plan?month=2026-06"),
    history: await json(app, "/api/v1/reports/history?months=2&endMonth=2026-06"),
  };
}

async function createTracking(app: App, id: string, kind: "asset" | "liability", name: string) {
  const response = await send(app, "POST", "/api/v1/accounts", { id, name, kind });
  expect(response.status).toBe(201);
  return (await response.json() as { account: { onBudget: boolean } }).account;
}

test("a tracking account is off-budget, and on-budget is refused", async () => {
  const { app } = makeApp();
  expect(await createTracking(app, "gold", "asset", "Gold")).toMatchObject({ onBudget: false });
  const onBudget = await send(app, "POST", "/api/v1/accounts", { name: "House", kind: "asset", onBudget: true });
  expect(onBudget.status).toBe(422);
  expect(await onBudget.json()).toMatchObject({ code: "projection_invalid" });

  await send(app, "POST", "/api/v1/accounts", { id: "spare", name: "Spare", kind: "checking" });
  const patched = await send(app, "PATCH", "/api/v1/accounts/spare", { kind: "liability" });
  expect(await patched.json()).toMatchObject({ account: { kind: "liability", onBudget: false } });
});

test("a balance update writes one adjustment and moves the account balance", async () => {
  const { app, db } = makeApp();
  await createTracking(app, "gold", "asset", "Gold");
  const first = await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 2_50_000_00 });
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ previousCents: 0, diffCents: 2_50_000_00 });
  const second = await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 2_40_000_00, asOf: "2026-06-20" });
  expect(await second.json()).toMatchObject({ previousCents: 2_50_000_00, diffCents: -10_000_00 });
  const same = await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 2_40_000_00 });
  expect(await same.json()).toEqual({ previousCents: 2_40_000_00, diffCents: 0, adjustmentId: null });

  const rows = db.select().from(schema.transactions).where(eq(schema.transactions.accountId, "gold")).all();
  expect(rows.map((row) => [row.origin, row.amountCents, row.date, row.cleared, row.reconciled])).toEqual([
    ["reconcile", 2_50_000_00, TODAY, true, true],
    ["reconcile", -10_000_00, TODAY, true, true],
  ]);
  const listed = await json(app, "/api/v1/accounts") as { accounts: Array<{ id: string; balanceCents: number }> };
  expect(listed.accounts.find((row) => row.id === "gold")?.balanceCents).toBe(2_40_000_00);
});

test("a balance update dated before a later update is refused and books nothing", async () => {
  const { app, db } = makeApp();
  await createTracking(app, "gold", "asset", "Gold");
  await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 1_00_000_00, asOf: "2026-01-01" });
  await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 2_00_000_00, asOf: "2026-03-01" });
  const backdated = await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 1_50_000_00, asOf: "2026-02-01" });
  expect(backdated.status).toBe(409);
  expect(await backdated.json()).toMatchObject({ code: "later_balance_update" });
  expect(db.select().from(schema.transactions).where(eq(schema.transactions.accountId, "gold")).all()).toHaveLength(2);
  const listed = await json(app, "/api/v1/accounts") as { accounts: Array<{ id: string; balanceCents: number }> };
  expect(listed.accounts.find((row) => row.id === "gold")?.balanceCents).toBe(2_00_000_00);
});

test("a balance update is refused for a budget account, and the body parses strictly", async () => {
  const { app, db } = makeApp();
  seed(db);
  const refused = await send(app, "POST", "/api/v1/accounts/bank/balance", { balanceCents: 1 });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ code: "not_tracking_account" });
  expect((await send(app, "POST", "/api/v1/accounts/nope/balance", { balanceCents: 1 })).status).toBe(404);
  await createTracking(app, "gold", "asset", "Gold");
  expect((await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 1, force: true })).status).toBe(400);
  expect((await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 1.5 })).status).toBe(400);
});

test("a tracking account holds no ordinary rows", async () => {
  const { app } = makeApp();
  await createTracking(app, "gold", "asset", "Gold");
  const response = await send(app, "POST", "/api/v1/transactions", {
    accountId: "gold", amountCents: -500_00, date: TODAY, payeeName: "Jeweller",
  });
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: "projection_invalid" });
});

test("no flow, report, plan or Ready to Assign figure moves for a tracking account", async () => {
  const { app, db } = makeApp();
  seed(db);
  const before = await aggregates(app);

  await createTracking(app, "gold", "asset", "Gold");
  await createTracking(app, "friend", "liability", "Loan from Asha");
  await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 2_50_000_00, asOf: "2026-05-20" });
  await send(app, "POST", "/api/v1/accounts/friend/balance", { balanceCents: -50_000_00, asOf: "2026-06-02" });
  await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 2_60_000_00 });

  expect(await aggregates(app)).toEqual(before);
});

test("a payment to a tracking liability is a repayment, and an asset sale is no transfer out", async () => {
  const { app, db } = makeApp();
  seed(db);
  await createTracking(app, "friend", "liability", "Loan from Asha");
  await send(app, "POST", "/api/v1/accounts/friend/balance", { balanceCents: -50_000_00, asOf: "2026-06-01" });
  const paid = await send(app, "POST", "/api/v1/transactions", {
    accountId: "bank", transferAccountId: "friend", amountCents: -10_000_00, date: "2026-06-10",
  });
  expect(paid.status).toBe(201);
  // Selling part of an asset into the bank: only the bank's leg is activity, and an inflow to cash is not a transfer out.
  await createTracking(app, "gold", "asset", "Gold");
  await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 1_00_000_00, asOf: "2026-06-01" });
  const sold = await send(app, "POST", "/api/v1/transactions", {
    accountId: "gold", transferAccountId: "bank", amountCents: -20_000_00, date: "2026-06-12",
  });
  expect(sold.status).toBe(201);
  const overview = await json(app, "/api/v1/overview?period=month&asOf=2026-06-20");
  expect(overview).toMatchObject({ flows: { spendingCents: 1_000_00, repaymentsCents: 10_000_00, transfersCents: 0 } });
  const position = netPositionResponse.parse(await json(app, "/api/v1/net-position?months=1"));
  expect(position.accounts.find((row) => row.id === "friend")?.balanceCents).toBe(-40_000_00);
});

test("the net position counts on-budget cash and assets against every debt", async () => {
  const { app, db } = makeApp();
  seed(db);
  await createTracking(app, "gold", "asset", "Gold");
  await createTracking(app, "friend", "liability", "Loan from Asha");
  await send(app, "POST", "/api/v1/accounts/gold/balance", { balanceCents: 2_50_000_00, asOf: "2026-05-20" });
  await send(app, "POST", "/api/v1/accounts/friend/balance", { balanceCents: -50_000_00, asOf: "2026-06-02" });

  const position = netPositionResponse.parse(await json(app, "/api/v1/net-position?months=2"));
  const bank = 100_000_00 - 1_000_00;
  const assets = bank + 2_50_000_00;
  const debts = 2_000_00 + 3_00_000_00 + 50_000_00;
  expect(position).toMatchObject({ asOf: TODAY, assetsCents: assets, debtsCents: debts, netCents: assets - debts });
  // The brokerage is off-budget cash (an investment), and Closed is archived.
  expect(position.accounts.map((row) => [row.id, row.side])).toEqual([
    ["loan", "debt"], ["card", "debt"], ["gold", "asset"], ["friend", "debt"], ["bank", "asset"],
  ]);
  // May ends before the June spend and the liability; June is live.
  expect(position.months).toEqual([
    { month: "2026-05", asOf: "2026-05-31", assetsCents: 100_000_00 + 2_50_000_00, debtsCents: 2_000_00 + 3_00_000_00,
      netCents: 100_000_00 + 2_50_000_00 - 2_000_00 - 3_00_000_00, changeCents: 2_48_000_00 },
    { month: "2026-06", asOf: TODAY, assetsCents: assets, debtsCents: debts, netCents: assets - debts, changeCents: -51_000_00 },
  ]);
});

test("net position rejects a bad count and unknown keys", async () => {
  const { app } = makeApp();
  for (const path of ["/api/v1/net-position?months=0", "/api/v1/net-position?months=25", "/api/v1/net-position?endMonth=2026-06"]) {
    expect((await app.request(path)).status, path).toBe(400);
  }
});

test("a card in credit counts as an asset, never as a negative debt", async () => {
  const { app } = makeApp();
  await send(app, "POST", "/api/v1/accounts", { id: "bank", name: "Bank", kind: "savings", openingBalanceCents: 10_000_00 });
  await send(app, "POST", "/api/v1/accounts", { id: "card", name: "Card", kind: "credit_card", openingBalanceCents: 3_000_00 });

  const position = netPositionResponse.parse(await json(app, "/api/v1/net-position?months=1"));
  expect(position).toMatchObject({ assetsCents: 13_000_00, debtsCents: 0, netCents: 13_000_00 });
  expect(position.accounts.find((row) => row.id === "card")?.side).toBe("asset");
  expect(position.months.at(-1)).toMatchObject({ assetsCents: 13_000_00, debtsCents: 0, netCents: 13_000_00 });
  const standing = await json(app, "/api/v1/standing") as { netPosition: unknown };
  expect(standing.netPosition).toEqual({ assetsCents: 13_000_00, debtsCents: 0, netCents: 13_000_00 });
});

test("the net position is as of today: a row dated later does not move it", async () => {
  const { app, db } = makeApp();
  seed(db);
  const before = netPositionResponse.parse(await json(app, "/api/v1/net-position?months=1"));
  db.insert(schema.transactions).values({ id: "later", accountId: "bank", amountCents: -5_000_00, date: "2026-06-21" }).run();

  const after = netPositionResponse.parse(await json(app, "/api/v1/net-position?months=1"));
  expect(after).toEqual(before);
  expect(after.asOf).toBe(TODAY);
  const standing = await json(app, "/api/v1/standing") as { netPosition: unknown };
  expect(standing.netPosition).toEqual({ assetsCents: before.assetsCents, debtsCents: before.debtsCents, netCents: before.netCents });
});

test("month history sums past 2^53 exactly, the same as the live position", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts).values({ id: "bank", name: "Bank", kind: "savings" }).run();
  db.insert(schema.transactions).values([
    { id: "a", accountId: "bank", amountCents: Number.MAX_SAFE_INTEGER, date: "2026-05-01" },
    { id: "b", accountId: "bank", amountCents: 2, date: "2026-05-02" },
    { id: "c", accountId: "bank", amountCents: -Number.MAX_SAFE_INTEGER, date: "2026-05-03" },
  ]).run();

  const position = netPositionResponse.parse(await json(app, "/api/v1/net-position?months=2"));
  expect(position.netCents).toBe(2);
  expect(position.months.map((month) => month.netCents)).toEqual([2, 2]);
});
