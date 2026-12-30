import { expect, test } from "vitest";

import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import * as schema from "../db/schema.ts";
import { householdToday } from "../ledger/settings.ts";
import { send, testApp } from "../test_support.ts";
import { addDays } from "../time.ts";

test("an account round-trips its kind, last4 and billing days, and PATCH keeps omitted fields", async () => {
  const { app } = testApp();
  const created = await send(app, "POST", "/api/v1/accounts", {
    name: "HDFC Millennia", kind: "credit_card", last4: "7730", statementDay: 5, paymentDueDay: 23,
  });
  expect(created.status).toBe(201);
  expect(created.headers.get("location")).toBe(`/api/v1/accounts/${created.body.account.id}`);
  expect(created.body.account).toMatchObject({
    name: "HDFC Millennia", kind: "credit_card", last4: "7730", statementDay: 5, paymentDueDay: 23,
    archived: false, openingBalanceCents: 0, balanceCents: 0,
  });
  const id = created.body.account.id;
  const patched = await send(app, "PATCH", `/api/v1/accounts/${id}`, { name: "Millennia" });
  expect(patched.body.account).toMatchObject({ name: "Millennia", last4: "7730", statementDay: 5, paymentDueDay: 23 });
  expect((await send(app, "GET", `/api/v1/accounts/${id}`)).body.account.name).toBe("Millennia");
});

test("bad shapes are 400 and billing days belong to a card only", async () => {
  const { app } = testApp();
  for (const body of [
    { name: "Loan", kind: "loan" },
    { name: "Card", kind: "credit_card", last4: "12345" },
    { name: "Card", kind: "credit_card", last4: "77a0" },
    { name: "Card", kind: "credit_card", statementDay: 32 },
    { name: "Bank", onBudget: false },
  ]) {
    expect((await send(app, "POST", "/api/v1/accounts", body)).status, JSON.stringify(body)).toBe(400);
  }
  const refused = await send(app, "POST", "/api/v1/accounts", { name: "Savings", kind: "savings", paymentDueDay: 5 });
  expect(refused.status).toBe(422);
  expect(refused.body.code).toBe("projection_invalid");
  expect((await send(app, "GET", "/api/v1/accounts")).body.accounts).toEqual([]);
});

test("balances count transfers and split cleared from uncleared", async () => {
  const { app } = testApp();
  const bank = (await send(app, "POST", "/api/v1/accounts", { name: "Bank", openingBalanceCents: 1000_00 })).body.account.id;
  const cash = (await send(app, "POST", "/api/v1/accounts", { name: "Cash", kind: "cash" })).body.account.id;
  await send(app, "POST", "/api/v1/transactions", { accountId: bank, amountCents: -200_00, date: "2026-09-01", cleared: false });
  await send(app, "POST", "/api/v1/transactions", { accountId: bank, transferAccountId: cash, amountCents: -300_00, date: "2026-09-02" });
  const accounts = (await send(app, "GET", "/api/v1/accounts")).body.accounts;
  expect(accounts.find((a: { id: string }) => a.id === bank)).toMatchObject({
    balanceCents: 500_00, clearedBalanceCents: 700_00, unclearedBalanceCents: -200_00,
  });
  // Both legs start alike, so one transfer never shows two different states.
  expect(accounts.find((a: { id: string }) => a.id === cash)).toMatchObject({ balanceCents: 300_00, clearedBalanceCents: 300_00 });
});

const rta = async (app: Parameters<typeof send>[0]) => (await send(app, "GET", "/api/v1/budget/plan")).body.readyToAssign;

test("an account that holds money is archived only with the entry that empties it, and one undo reverts both", async () => {
  const { app, db } = testApp();
  const id = (await send(app, "POST", "/api/v1/accounts", { name: "Old savings", openingBalanceCents: 1_000_00 })).body.account.id;
  const path = "/api/v1/accounts/" + id, today = householdToday(db);
  // Today shows zero, but a future entry still brings money in.
  await send(app, "POST", "/api/v1/transactions", { accountId: id, amountCents: -1_000_00, date: today });
  await send(app, "POST", "/api/v1/transactions", { accountId: id, amountCents: 40_00, date: addDays(today, 5) });
  expect(await send(app, "PATCH", path, { archived: true })).toMatchObject({ status: 409, body: { code: "account_not_empty", adjustmentCents: -40_00 } });
  expect((await send(app, "PATCH", path, { archived: true, adjustmentCents: -39_00 })).status).toBe(409);
  expect((await send(app, "PATCH", path, { adjustmentCents: -40_00 })).status).toBe(400);
  expect(db.select().from(schema.transactions).all()).toHaveLength(2);
  const archived = await send(app, "PATCH", path, { archived: true, adjustmentCents: -40_00 });
  expect(archived.body.account).toMatchObject({ archived: true, upcomingBalanceCents: 0 });
  expect(db.select().from(schema.transactions).all().filter(row => row.payeeName === "Balance adjustment")).toMatchObject([{ amountCents: -40_00, date: today, cleared: true }]);
  await send(app, "POST", "/api/v1/changes/undo", { id: archived.body.changeId });
  expect((await send(app, "GET", path)).body.account).toMatchObject({ archived: false, upcomingBalanceCents: 40_00, entryCount: 2 });
});

test("archiving with an adjustment takes the money out of Ready to Assign, and an account archived with money keeps it", async () => {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "old", name: "Old", openingBalanceCents: 70_00, archived: true }, { id: "now", name: "Now", openingBalanceCents: 30_00 }]).run();
  expect(await rta(app)).toBe(100_00);
  expect((await send(app, "PATCH", "/api/v1/accounts/now", { archived: true, adjustmentCents: -30_00 })).status).toBe(200);
  expect(await rta(app)).toBe(70_00);
  expect((await send(app, "PATCH", "/api/v1/accounts/old", { name: "Older", archived: true })).status).toBe(200);
  expect((await send(app, "PATCH", "/api/v1/accounts/old", { archived: false })).body.account).toMatchObject({ archived: false, balanceCents: 70_00 });
});

test("an archived card leaves the plan once its payment envelope is empty", async () => {
  const { app } = testApp();
  const card = (await send(app, "POST", "/api/v1/accounts", { name: "Card", kind: "credit_card" })).body.account.id;
  const categoryId = canonicalCreditCardPaymentCategoryId(card), month = "2026-09";
  const shown = async () => (await send(app, "GET", "/api/v1/budget/plan?month=" + month)).body.groups.flatMap((g: { categories: { categoryId: string }[] }) => g.categories.map(c => c.categoryId));
  await send(app, "POST", "/api/v1/budget/assign", { categoryId, month, assignedCents: 100 });
  await send(app, "PATCH", "/api/v1/accounts/" + card, { archived: true });
  expect(await shown()).toContain(categoryId);
  await send(app, "POST", "/api/v1/budget/assign", { categoryId, month, assignedCents: 0 });
  expect(await shown()).not.toContain(categoryId);
  await send(app, "PATCH", "/api/v1/accounts/" + card, { archived: false });
  expect(await shown()).toContain(categoryId);
});

test("balances stop at today and say what future entries bring them to", async () => {
  const { app, db } = testApp();
  const today = householdToday(db);
  db.insert(schema.accounts).values({ id: "a", name: "Bank", openingBalanceCents: 100 }).run();
  db.insert(schema.transactions).values([
    { id: "now", accountId: "a", amountCents: -10, date: today, cleared: true }, { id: "later", accountId: "a", amountCents: -5, date: addDays(today, 1), cleared: true },
  ]).run();
  const expected = { balanceCents: 90, clearedBalanceCents: 90, unclearedBalanceCents: 0, upcomingBalanceCents: 85, futureCount: 1, entryCount: 2 };
  expect((await send(app, "GET", "/api/v1/accounts/a")).body.account).toMatchObject(expected);
  expect((await send(app, "GET", "/api/v1/accounts")).body.accounts).toMatchObject([expected]);
  expect((await send(app, "GET", "/api/v1/bootstrap")).body.accounts).toMatchObject([expected]);
});

test("deleting an account removes its rows, the other leg of its transfers, its bills and its card envelope", async () => {
  const { app, db } = testApp();
  const bank = (await send(app, "POST", "/api/v1/accounts", { name: "Bank" })).body.account.id;
  const card = (await send(app, "POST", "/api/v1/accounts", { name: "Card", kind: "credit_card" })).body.account.id;
  await send(app, "POST", "/api/v1/transactions", { accountId: bank, transferAccountId: card, amountCents: -500, date: "2026-09-02" });
  await send(app, "POST", "/api/v1/transactions", { accountId: card, amountCents: -900, date: "2026-09-03" });
  await send(app, "POST", "/api/v1/bills", { name: "Netflix", accountId: card, amountCents: -649_00, cadence: "monthly", nextDueDate: "2026-10-12" });
  await send(app, "GET", "/api/v1/budget/plan?month=2026-09");
  const paymentId = canonicalCreditCardPaymentCategoryId(card);
  await send(app, "POST", "/api/v1/budget/assign", { categoryId: paymentId, month: "2026-09", assignedCents: 100 });

  expect((await send(app, "DELETE", `/api/v1/accounts/${card}`)).body).toEqual({ deleted: true, id: card, changeId: expect.any(Number) });
  expect(db.select().from(schema.transactions).all()).toEqual([]);
  expect(db.select().from(schema.recurrences).all()).toEqual([]);
  expect(db.select().from(schema.budgets).all()).toEqual([]);
  expect(db.select().from(schema.categories).all().map((c) => c.id)).not.toContain(paymentId);
  expect((await send(app, "DELETE", `/api/v1/accounts/${card}`)).status).toBe(404);
});

test("a card owns one payment category immediately and renaming it keeps the category in sync", async () => {
  const { app, db } = testApp();
  const card = (await send(app, "POST", "/api/v1/accounts", { name: "Card", kind: "credit_card" })).body.account;
  const id = canonicalCreditCardPaymentCategoryId(card.id);
  const category = () => db.select().from(schema.categories).all().find(row => row.id === id);
  expect(category()?.name).toBe("Card");
  await send(app, "PATCH", "/api/v1/accounts/" + card.id, { name: "Travel" });
  expect(category()?.name).toBe("Travel");
  expect((await send(app, "DELETE", "/api/v1/categories/" + id)).status).toBe(409);
  expect(category()?.name).toBe("Travel");
});

test("removing a bill account leaves payments booked on another account intact", async () => {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([{ id: "a", name: "Savings" }, { id: "b", name: "Cash" }]).run();
  const bill = (await send(app, "POST", "/api/v1/bills", {
    name: "Power", accountId: "a", amountCents: -1000, cadence: "monthly", nextDueDate: "2026-12-12",
  })).body.bill;
  expect((await send(app, "POST", "/api/v1/bills/" + bill.id + "/mark-paid", { accountId: "b" })).status).toBe(201);
  expect((await send(app, "DELETE", "/api/v1/accounts/a")).status).toBe(200);
  expect(db.select().from(schema.transactions).all()).toMatchObject([{ accountId: "b", amountCents: -1000, recurrenceId: null }]);
});

test("removing a card keeps other accounts’ rows and bills that referenced its payment category", async () => {
  const { app, db } = testApp();
  const bank = (await send(app, "POST", "/api/v1/accounts", { name: "Bank" })).body.account.id;
  const card = (await send(app, "POST", "/api/v1/accounts", { name: "Card", kind: "credit_card" })).body.account.id;
  const categoryId = canonicalCreditCardPaymentCategoryId(card);
  const row = { accountId: bank, categoryId, amountCents: -2500 };
  // Worthnook 0.5.0 and older saved these.
  db.insert(schema.transactions).values({ ...row, id: "old", date: "2026-09-03" }).run();
  db.insert(schema.recurrences).values({ ...row, id: "old", name: "Monthly charge", cadence: "monthly", nextDueDate: "2026-10-03" }).run();
  expect((await send(app, "PATCH", "/api/v1/accounts/" + card, { kind: "checking" })).status).toBe(409);
  expect((await send(app, "DELETE", "/api/v1/accounts/" + card)).status).toBe(200);
  expect(db.select().from(schema.transactions).all()).toMatchObject([{ ...row, categoryId: null }]);
  expect(db.select().from(schema.recurrences).all()).toMatchObject([{ ...row, categoryId: null }]);
});

test("the same id sent twice makes one account", async () => {
  const { app } = testApp();
  const body = { id: crypto.randomUUID(), name: "Card", kind: "credit_card" };
  for (let i = 0; i < 2; i++) expect(await send(app, "POST", "/api/v1/accounts", body)).toMatchObject({ status: 201, body: { account: { id: body.id } } });
  expect((await send(app, "GET", "/api/v1/accounts")).body.accounts).toHaveLength(1);
  expect((await send(app, "POST", "/api/v1/accounts", { ...body, name: "Other" })).status).toBe(409);
  expect((await send(app, "POST", "/api/v1/accounts", { ...body, id: "mine" })).status).toBe(400);
});
