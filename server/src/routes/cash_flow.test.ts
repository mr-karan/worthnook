import { expect, test } from "vitest";

import { accounts, categories, categoryGroups, recurrences, transactions } from "../db/schema.ts";
import { householdToday } from "../ledger/settings.ts";
import { send, testApp } from "../test_support.ts";
import { addDays } from "../time.ts";

test("cash flow separates expected income from funds on hand and never double counts booked charges", async () => {
  const { app, db } = testApp();
  const today = householdToday(db);
  const tomorrow = addDays(today, 1);
  db.insert(accounts).values([
    { id: "bank", name: "Bank", openingBalanceCents: 5000 },
    { id: "cash", name: "Wallet", openingBalanceCents: 100 },
    { id: "archived", name: "Old", archived: true },
  ]).run();
  db.insert(recurrences).values([
    { id: "rent", name: "Rent", accountId: "bank", amountCents: -4000, cadence: "monthly", nextDueDate: tomorrow },
    { id: "paid", name: "Light", accountId: "bank", amountCents: -1000, cadence: "monthly", nextDueDate: tomorrow },
    { id: "overdue", name: "Gas", accountId: "bank", amountCents: -100, cadence: "monthly", nextDueDate: addDays(today, -1) },
    { id: "job", name: "Salary", accountId: "bank", amountCents: 9000, cadence: "weekly", nextDueDate: addDays(today, -6) },
    { id: "inactive", name: "Gym", accountId: "bank", amountCents: -400, cadence: "weekly", nextDueDate: tomorrow, active: false },
  ]).run();
  db.insert(transactions).values([
    { id: "paid", accountId: "bank", amountCents: -1000, date: today, payeeName: "LIGHT" },
    { id: "advance", accountId: "bank", amountCents: 9000, date: tomorrow, payeeName: "Salary" },
  ]).run();
  await send(app, "POST", "/api/v1/transactions", {
    accountId: "bank", transferAccountId: "cash", amountCents: -250, date: addDays(today, 2),
  });
  const path = "/api/v1/cash-flow?through=" + addDays(today, 9);
  const before = db.$client.query("select total_changes()").get();
  const res = await send(app, "GET", path);
  expect(res.status).toBe(200);
  expect(res.body.accounts).toHaveLength(2);
  expect(res.body.events).toMatchObject([
    { kind: "bill", name: "Gas", projectedBalanceCents: 3900 },
    { kind: "bill", name: "Rent", projectedBalanceCents: -100 },
    { kind: "income", date: tomorrow, projectedBalanceCents: 8900, withoutIncomeCents: -100 },
    { kind: "transfer", accountId: "bank", projectedBalanceCents: 8650, withoutIncomeCents: -350 },
    { kind: "transfer", accountId: "cash", projectedBalanceCents: 350 },
    { kind: "income", date: addDays(today, 8), projectedBalanceCents: 17650, withoutIncomeCents: -350 },
  ]);
  const one = await send(app, "GET", path + "&accountId=cash");
  expect(one.body.events).toEqual([res.body.events[4]]);
  const skipped = await send(app, "GET", path + "&skipIncome=" + encodeURIComponent(res.body.events[2].incomeKey));
  expect(skipped.body.events[2]).toMatchObject({ skipped: true, projectedBalanceCents: -100 });
  expect(skipped.body.events[5]).toMatchObject({ projectedBalanceCents: 8650, withoutIncomeCents: -350 });
  expect(skipped.body.events[4]).toEqual(res.body.events[4]);
  expect((await send(app, "GET", path + "&skipIncome=gone")).status).toBe(409);
  expect(db.$client.query("select total_changes()").get()).toEqual(before);
  expect((await send(app, "GET", path + "&bad=1")).status).toBe(400);
  expect((await send(app, "GET", "/api/v1/cash-flow?through=" + addDays(today, -1))).status).toBe(400);
  expect((await send(app, "GET", "/api/v1/cash-flow?through=" + addDays(today, 731))).status).toBe(400);
});

test("only an exact statement match clears rows, changing just this account even for transfers", async () => {
  const { app, db } = testApp();
  const today = householdToday(db);
  db.insert(accounts).values([
    { id: "a", name: "Bank", openingBalanceCents: 10000 },
    { id: "b", name: "Wallet" },
  ]).run();
  db.insert(transactions).values([
    { id: "old", accountId: "a", amountCents: -900, date: addDays(today, -120) },
    { id: "recent", accountId: "a", amountCents: 200, date: today, cleared: true },
    { id: "future", accountId: "a", amountCents: -500, date: addDays(today, 1), cleared: true },
  ]).run();
  const transfer = await send(app, "POST", "/api/v1/transactions", {
    accountId: "b", transferAccountId: "a", amountCents: -800, date: today,
  });
  const path = "/api/v1/accounts/a/reconcile";
  const review = (await send(app, "GET", path)).body;
  expect(review).toMatchObject({ balanceCents: 10100, clearedBalanceCents: 10200 });
  const leg = review.entries.find((entry: { amountCents: number }) => entry.amountCents === 800);
  expect(leg.name).toContain("Wallet");
  const body = { revision: review.revision, transactionIds: [leg.id, "recent", "old"], statementBalanceCents: 9900 };
  for (const transactionIds of [["future"], ["old", "old"], [transfer.body.transaction.id]]) {
    expect((await send(app, "POST", path, { ...body, transactionIds })).status).toBe(400);
  }
  expect((await send(app, "POST", path, { ...body, statementBalanceCents: 9899 })).status).toBe(409);
  expect((await send(app, "GET", path)).body).toEqual(review);
  expect((await send(app, "POST", path, body)).body).toEqual({ accountId: "a", clearedBalanceCents: 9900, changed: 3 });
  expect((await send(app, "POST", path, body)).status).toBe(409);
  expect((await send(app, "GET", path)).body).toMatchObject({ balanceCents: 10100, clearedBalanceCents: 9900 });
  expect((await send(app, "GET", "/api/v1/accounts/b")).body.account.clearedBalanceCents).toBe(-800);
  expect((await send(app, "GET", "/api/v1/accounts/missing/reconcile")).status).toBe(404);
});

test("early paychecks count once and neither future earnings nor paused deposits inflate the plan", async () => {
  const { app, db } = testApp();
  const today = householdToday(db);
  const nextDueDate = addDays(today, 1);
  db.insert(accounts).values({ id: "a", name: "Bank", openingBalanceCents: 10 }).run();
  db.insert(transactions).values({ id: "wages", accountId: "a", date: addDays(today, -1), amountCents: 500, payeeName: "WORK" }).run();
  const before = (await send(app, "GET", "/api/v1/bootstrap")).body;
  for (const [name, active] of [["Work", true], ["Other", false]] as const) {
    const response = await send(app, "POST", "/api/v1/bills", {
      accountId: "a", amountCents: 500, name, active, nextDueDate, cadence: "weekly",
    });
    expect(response.status).toBe(201);
  }
  const projection = await send(app, "GET", "/api/v1/cash-flow?through=" + addDays(today, 10));
  expect(projection.body.accounts[0].balanceCents).toBe(510);
  expect(projection.body.events).toMatchObject([
    { kind: "income", name: "Work", date: addDays(today, 8), projectedBalanceCents: 1010, withoutIncomeCents: 510 },
  ]);
  const after = (await send(app, "GET", "/api/v1/bootstrap")).body;
  expect(after.budget).toEqual(before.budget);
  expect(after.bills.totals.unpaidCents).toBe(0);
  expect(after.bills.reminders).toEqual([]);
});

test("a future refund keeps its sign when expected income is excluded, and a booked bill appears once", async () => {
  const { app, db } = testApp();
  const date = addDays(householdToday(db), 3);
  db.insert(accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(categoryGroups).values({ id: "g", name: "Expenses" }).run();
  db.insert(categories).values({ id: "c", groupId: "g", name: "Bills" }).run();
  db.insert(recurrences).values({
    id: "bill", accountId: "bank", name: "Power", nextDueDate: date, amountCents: -300, cadence: "monthly",
  }).run();
  db.insert(transactions).values([
    { id: "charge", accountId: "bank", payeeName: "Power", amountCents: -300, date },
    { id: "refund", accountId: "bank", payeeName: "Shop", amountCents: 90, date, categoryId: "c" },
  ]).run();
  const response = await send(app, "GET", "/api/v1/cash-flow?through=" + date);
  expect(response.body.events).toMatchObject([
    { id: "charge", kind: "transaction", projectedBalanceCents: -300 },
    { id: "refund", kind: "transaction", projectedBalanceCents: -210, withoutIncomeCents: -210 },
  ]);
});

test("a delayed paycheck lands on its recorded date without consuming next week’s deposit", async () => {
  const { app, db } = testApp();
  const today = householdToday(db);
  db.insert(accounts).values({ id: "a", name: "Bank" }).run();
  db.insert(recurrences).values({
    id: "salary", name: "Work", accountId: "a", amountCents: 5000, cadence: "weekly", nextDueDate: today,
  }).run();
  db.insert(transactions).values({ id: "deposit", date: addDays(today, 1), accountId: "a", amountCents: 5000, payeeName: "Work" }).run();
  const projection = await send(app, "GET", "/api/v1/cash-flow?through=" + addDays(today, 7));
  expect(projection.body.events).toMatchObject([
    { date: addDays(today, 1), projectedBalanceCents: 5000 },
    { date: addDays(today, 7), projectedBalanceCents: 10000 },
  ]);
});
