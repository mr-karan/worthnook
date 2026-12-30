import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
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
    "settings", "owner", "today", "month", "period", "accounts", "cardCategories", "categoryGroups", "categories", "hiddenCategories", "budget", "bills", "recentTransactions",
  ]);
  expect(body.settings).toEqual({ currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "UTC", aiEnabled: true });
  expect(body.owner).toBeNull();
  expect(body).toMatchObject({ today: "2026-12-06", month: "2026-12", period: { startDate: "2026-12-01", endDate: "2026-12-31", elapsedDays: 6, totalDays: 31 } });
  expect(body.accounts.map((a: any) => [a.name, a.balanceCents, a.last4, a.kind, a.paymentDueDay])).toEqual([
    ["HDFC Savings", 10_000_00 - (35 * 36 / 2) * 100, "4821", "savings", null],
    ["HDFC Millennia", 0, "7730", "credit_card", 23],
  ]);
  expect(body.cardCategories).toEqual({ [canonicalCreditCardPaymentCategoryId("card")]: "card" });
  expect(body.categoryGroups.map((g: any) => g.name)).toContain("Bills");
  expect(body.categories.map((c: any) => c.name)).not.toContain("Hidden");
  expect(body.hiddenCategories.map((c: any) => c.name)).toEqual(["Hidden"]);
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

test("bootstrap resolves local references, rolls back a late error and returns live data on retry", async () => {
  const { app } = testApp();
  const post = (body: unknown) => send(app, "POST", "/api/v1/bootstrap/apply", body);
  const input = {
    id: crypto.randomUUID(), settings: { salaryDay: 5, timezone: "Asia/Kolkata" },
    accounts: [{ key: "bank", name: "Bank", openingBalanceCents: 5000 },
      { key: "card", name: "Card", kind: "credit_card", statementDay: 2, paymentDueDay: 20, last4: "1234" }],
    categoryGroups: [{ key: "needs", name: "Needs" }],
    categories: [{ key: "food", groupKey: "needs", name: "Food",
      target: { kind: "monthly", behavior: "refill", amountCents: 3000, dueDay: 10 } }],
    assignments: [{ categoryKey: "food", assignedCents: 1200 }],
    bills: [{ key: "milk", accountKey: "bank", categoryKey: "food", name: "Milk",
      amountCents: -500, nextDueDate: "2026-12-08", cadence: "monthly" }],
  };
  const before = (await send(app, "GET", "/api/v1/bootstrap")).body;
  expect((await post({ ...input, bills: [{ ...input.bills[0], accountKey: "missing" }] })).status).toBe(400);
  expect((await post({ ...input, bills: [{ ...input.bills[0], categoryKey: undefined, categoryId: "missing" }] })).status).toBe(422);
  expect((await post({ ...input, categories: [...input.categories, ...input.categories] })).status).toBe(400);
  expect((await post({ ...input, settings: { unknown: 1 } })).status).toBe(400);
  expect((await send(app, "GET", "/api/v1/bootstrap")).body).toEqual(before);
  const { status, body: { ids, bootstrap } } = await post(input);
  expect(status).toBe(200);
  expect(bootstrap.settings).toMatchObject(input.settings);
  expect(bootstrap.categories).toHaveLength(2);
  expect(bootstrap.budget).toMatchObject({ readyToAssign: 3800, underfundedCents: 1800 });
  expect(bootstrap.bills.dueSoon[0].bill).toMatchObject({
    id: ids.bills.milk, accountId: ids.accounts.bank, categoryId: ids.categories.food, anchorDay: 8,
  });
  expect((await post({ ...input, month: "2027-01" })).status).toBe(409);
  await send(app, "PATCH", "/api/v1/accounts/" + ids.accounts.bank, { name: "Renamed" });
  const retry = await post(input);
  expect(retry.body.ids).toEqual(ids);
  expect(retry.body.bootstrap.accounts).toHaveLength(2);
  expect(retry.body.bootstrap.accounts).toContainEqual(expect.objectContaining({ name: "Renamed" }));
  expect((await post({ id: crypto.randomUUID(), categories: [{ key: "gas", groupId: ids.categoryGroups.needs, name: "Gas" }],
    assignments: [{ categoryId: ids.categories.food, assignedCents: 3000 }],
    bills: [{ ...input.bills[0], categoryKey: "gas", accountKey: undefined, accountId: ids.accounts.bank }] })).status).toBe(200);
});

test("bulk edits are atomic, preserve payee memory and reject unsupported or oversized patches", async () => {
  const { app, db } = testApp();
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Needs" }).run();
  db.insert(schema.categories).values({ id: "food", name: "Food", groupId: "g" }).run();
  db.insert(schema.transactions).values(["a", "b"].map(id => ({ id, accountId: "bank", amountCents: -200, date: "2026-12-01" }))).run();
  const patch = { payeeName: "Market", categoryId: "food", cleared: true };
  const post = (transactionIds: string[], fields: unknown = patch) =>
    send(app, "POST", "/api/v1/transactions/bulk-update", { transactionIds, patch: fields });
  expect((await post(["a", "missing"])).status).toBe(404);
  expect((await post(["a", "b"], { categoryId: "missing" })).status).toBe(422);
  expect((await post(["a"], { amountCents: 123 })).status).toBe(400);
  expect((await post(["a", "a"])).status).toBe(400);
  expect((await post(Array.from({ length: 2001 }, (_, i) => String(i)))).status).toBe(400);
  expect(db.select().from(schema.payeeCategories).all()).toEqual([]);
  expect(db.select().from(schema.transactions).all().every(row => !row.cleared)).toBe(true);
  expect((await post(["a", "b"])).body).toMatchObject({ changedCount: 2, transactions: [patch, patch] });
  expect(db.select().from(schema.payeeCategories).all()).toMatchObject([{ categoryId: "food" }]);
});

test("auto-assign distinguishes a zero-sum change from a no-op and binds undo to the resulting revision", async () => {
  const { app, db } = testApp();
  db.insert(schema.accounts).values({ id: "a", name: "Cash", openingBalanceCents: 5000 }).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Needs" }).run();
  db.insert(schema.categories).values(["a", "b"].map(id => ({ id, name: id, groupId: "g" }))).run();
  const month = "2026-12";
  db.insert(schema.budgets).values([
    { month: "2026-11", categoryId: "a", assignedCents: 100 },
    { month, categoryId: "b", assignedCents: 100 },
  ]).run();
  const path = "/api/v1/budget/auto-assign";
  const strategy = "assigned_last_month";
  const preview = async () => (await send(app, "GET", path + "?month=" + month)).body.strategies;
  expect(await preview()).toContainEqual({ strategy, changedCount: 2, deltaCents: 0, addedCents: 100, removedCents: 100 });
  const { body: { undo } } = await send(app, "POST", path, { month, strategy });
  expect(await preview()).toContainEqual({ strategy, changedCount: 0, deltaCents: 0, addedCents: 0, removedCents: 0 });
  expect((await send(app, "POST", "/api/v1/budget/apply", undo)).status).toBe(200);
  expect((await send(app, "POST", "/api/v1/budget/apply", undo)).status).toBe(409);
});
