import { afterEach, beforeEach, expect, test, vi } from "vitest";

import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

test("bootstrap returns everything a client paints on launch, agreeing with the single-purpose routes", async () => {
  const { app, db } = testApp({ ai: { enabled: true } });
  db.insert(schema.accounts).values([
    { id: "bank", name: "HDFC Savings", kind: "savings", last4: "4821", openingBalanceCents: 10_000_00, sortOrder: 0 },
    { id: "card", name: "HDFC Millennia", kind: "credit_card", last4: "7730", statementDay: 5, paymentDueDay: 23, sortOrder: 1 },
    { id: "old", name: "Closed", archived: true, sortOrder: 2 },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Bills" }).run();
  db.insert(schema.categories).values([
    { id: "subs", groupId: "g", name: "Subscriptions" },
    { id: "hidden", groupId: "g", name: "Hidden", hidden: true },
  ]).run();
  await send(app, "POST", "/api/v1/bills", { name: "Netflix", accountId: "card", categoryId: "subs", amountCents: -649_00, cadence: "monthly", nextDueDate: "2026-12-08" });
  for (let n = 0; n < 35; n++) {
    await send(app, "POST", "/api/v1/transactions", { accountId: "bank", payeeName: `Shop ${n}`, amountCents: -(n + 1) * 100, date: "2026-12-01" });
  }

  const { status, body } = await send(app, "GET", "/api/v1/bootstrap");
  expect(status).toBe(200);
  expect(Object.keys(body)).toEqual([
    "settings", "owner", "today", "month", "period", "accounts", "categoryGroups", "categories", "budget", "bills", "recentTransactions",
  ]);
  expect(body.settings).toEqual({ currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "UTC", aiEnabled: true });
  expect(body.owner).toBeNull();
  expect(body).toMatchObject({ today: "2026-12-06", month: "2026-12", period: { startDate: "2026-12-01", endDate: "2026-12-31", elapsedDays: 6, totalDays: 31 } });
  expect(body.accounts.map((a: any) => [a.name, a.balanceCents, a.last4, a.kind, a.paymentDueDay])).toEqual([
    ["HDFC Savings", 10_000_00 - (35 * 36 / 2) * 100, "4821", "savings", null],
    ["HDFC Millennia", 0, "7730", "credit_card", 23],
  ]);
  expect(body.categoryGroups.map((g: any) => g.name)).toContain("Bills");
  expect(body.categories.map((c: any) => c.name)).not.toContain("Hidden");
  expect(body.bills.dueSoon.map((r: any) => r.bill.name)).toEqual(["Netflix"]);
  expect(body.recentTransactions).toHaveLength(30);

  expect(body.budget).toEqual((await send(app, "GET", "/api/v1/budget/plan?month=2026-12")).body);
  expect(body.bills).toEqual((await send(app, "GET", "/api/v1/bills/summary?month=2026-12")).body);
  expect(body.recentTransactions).toEqual((await send(app, "GET", "/api/v1/transactions/search?limit=30")).body.transactions);
});

test("bootstrap reads a requested month and checks its query", async () => {
  const { app } = testApp();
  const jan = await send(app, "GET", "/api/v1/bootstrap?month=2027-01");
  expect(jan.body).toMatchObject({ month: "2027-01", period: { startDate: "2027-01-01", elapsedDays: 0 }, settings: { aiEnabled: false } });
  expect((await send(app, "GET", "/api/v1/bootstrap?month=2027-1")).status).toBe(400);
  expect((await send(app, "GET", "/api/v1/bootstrap?full=1")).status).toBe(400);
});
