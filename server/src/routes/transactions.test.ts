import { expect, test } from "vitest";

import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

function makeApp() {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([
    { id: "bank", name: "HDFC Savings", kind: "savings" },
    { id: "cash", name: "Cash", kind: "cash" },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday" }).run();
  db.insert(schema.categories).values([
    { id: "food", groupId: "g", name: "Eating out" },
    { id: "groc", groupId: "g", name: "Groceries" },
  ]).run();
  return { app, db };
}

const expense = { accountId: "bank", amountCents: -340_00, date: "2026-09-05", payeeName: "Swiggy", categoryId: "food" };

test("a logged expense is stored cleared, manual, and readable by id", async () => {
  const { app } = makeApp();
  const created = await send(app, "POST", "/api/v1/transactions", expense);
  expect(created.status).toBe(201);
  expect(created.body.transaction).toMatchObject({ ...expense, cleared: true, origin: "manual", transferGroupId: null });
  const id = created.body.transaction.id;
  expect(created.headers.get("location")).toBe(`/api/v1/transactions/${id}`);
  const read = await send(app, "GET", `/api/v1/transactions/${id}`);
  expect(read.body).toMatchObject({ transaction: { id }, cardPayment: null });
  expect((await send(app, "GET", "/api/v1/transactions/nope")).status).toBe(404);
});

test("PATCH changes only what it names", async () => {
  const { app } = makeApp();
  const id = (await send(app, "POST", "/api/v1/transactions", { ...expense, cleared: false, notes: "dinner" })).body.transaction.id;
  const patched = await send(app, "PATCH", `/api/v1/transactions/${id}`, { amountCents: -360_00 });
  expect(patched.body.transaction).toMatchObject({ amountCents: -360_00, cleared: false, notes: "dinner", categoryId: "food" });
});

test("bodies parse strictly, dates must be real, and an illegal projection is a 422 naming the rule", async () => {
  const { app, db } = makeApp();
  for (const body of [
    { ...expense, origin: "sms" },
    { ...expense, labels: [] },
    { ...expense, tags: ["a".repeat(51)] },
    { ...expense, date: "2026-02-30" },
    { ...expense, date: "2099-01-01" },
    { ...expense, amountCents: 1.5 },
  ]) {
    expect((await send(app, "POST", "/api/v1/transactions", body)).status, JSON.stringify(body)).toBe(400);
  }
  const illegal = await send(app, "POST", "/api/v1/transactions", { ...expense, categoryId: "gone" });
  expect(illegal.status).toBe(422);
  expect(illegal.body).toMatchObject({ code: "projection_invalid" });
  expect(illegal.body.error).toContain("categoryId references missing entity gone");
  expect(db.select().from(schema.transactions).all()).toEqual([]);
  const id = (await send(app, "POST", "/api/v1/transactions", expense)).body.transaction.id;
  expect((await send(app, "PATCH", `/api/v1/transactions/${id}`, { origin: "transfer" })).status).toBe(400);
  expect((await send(app, "PATCH", `/api/v1/transactions/${id}`, { payeeName: "  " })).status).toBe(400);
  for (const method of ["PATCH", "DELETE"]) expect((await send(app, method, "/api/v1/transactions/nope", method === "PATCH" ? { notes: "x" } : undefined)).status).toBe(404);
});

test("a transfer books two mirrored legs; edits mirror and deleting one deletes both", async () => {
  const { app, db } = makeApp();
  const created = await send(app, "POST", "/api/v1/transactions", {
    accountId: "bank", transferAccountId: "cash", amountCents: -3000_00, date: "2026-09-02", notes: "ATM", payeeName: "Bank", occurredAt: 1_788_300_000_000,
  });
  expect(created.status).toBe(201);
  const legs = () => db.select().from(schema.transactions).all();
  expect(legs()).toHaveLength(2);
  const mirror = legs().find((r) => r.accountId === "cash")!;
  expect(mirror).toMatchObject({ amountCents: 3000_00, date: "2026-09-02", notes: "ATM", transferAccountId: "bank" });
  // The bank confirmed only its own side.
  expect(mirror).toMatchObject({ origin: "transfer", cleared: false, payeeName: null, occurredAt: null, categoryId: null });

  const id = created.body.transaction.id;
  await send(app, "PATCH", `/api/v1/transactions/${id}`, { amountCents: -2500_00, date: "2026-09-03", notes: "ATM withdrawal" });
  expect(legs().find((r) => r.accountId === "cash")).toMatchObject({ amountCents: 2500_00, date: "2026-09-03", notes: "ATM withdrawal" });
  for (const patch of [{ categoryId: "food" }, { accountId: "cash" }]) {
    expect(await send(app, "PATCH", `/api/v1/transactions/${id}`, patch)).toMatchObject({ status: 409, body: { code: "transfer_leg_locked" } });
  }

  const removed = await send(app, "DELETE", `/api/v1/transactions/${mirror.id}`);
  expect(removed.body.removedIds.sort()).toEqual([id, mirror.id].sort());
  expect(legs()).toEqual([]);
  expect((await send(app, "POST", "/api/v1/transactions", { ...expense, transferAccountId: "bank" })).status).toBe(400);
});

test("a person converts a card payment into a transfer", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts).values({ id: "card", name: "HDFC Millennia", kind: "credit_card" }).run();
  const paid = await send(app, "POST", "/api/v1/transactions", { accountId: "bank", amountCents: -5000_00, date: "2026-09-20", payeeName: "Credit card payment", categoryId: "groc" });
  const path = `/api/v1/transactions/${paid.body.transaction.id}`;
  expect((await send(app, "GET", path)).body.cardPayment).toMatchObject({ suggestedCounterpartAccountId: "card", counterpartTransactionIds: [] });
  expect((await send(app, "POST", path + "/convert-to-transfer", {})).status).toBe(400);
  const converted = await send(app, "POST", path + "/convert-to-transfer", { counterpartAccountId: "card" });
  expect(converted.status).toBe(200);
  expect(converted.body).toMatchObject({ transaction: { categoryId: null, transferAccountId: "card" }, mirror: { accountId: "card", amountCents: 5000_00 }, linkedExisting: false });
  expect((await send(app, "GET", path)).body.cardPayment).toBeNull();
  expect((await send(app, "POST", path + "/convert-to-transfer", { counterpartAccountId: "card" })).status).toBe(400);
});

test("a caller-supplied ID prevents duplicate purchases and transfer legs after a lost response", async () => {
  const { app, db } = makeApp();
  for (const transferAccountId of [null, "cash"]) {
    const body = { ...expense, transferAccountId, id: crypto.randomUUID() };
    const path = "/api/v1/transactions";
    const created = await send(app, "POST", path, body);
    expect(created.status).toBe(201);
    expect(created.body.transaction.id).toBe(body.id);
    const duplicate = await send(app, "POST", path, body);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe("transaction_id_conflict");
    expect((await send(app, "GET", path + "/" + body.id)).body).toMatchObject({ transaction: created.body.transaction });
  }
  expect(db.select().from(schema.transactions).all()).toHaveLength(3);
});

test("a card payment envelope takes no purchases or bills, however they arrive", async () => {
  const { app, db } = testApp();
  const post = (path: string, body: object, method = "POST") => send(app, method, "/api/v1/" + path, body);
  const bank = (await post("accounts", { name: "Bank" })).body.account.id;
  const card = (await post("accounts", { name: "Card", kind: "credit_card" })).body.account.id;
  const { group } = (await post("category-groups", { name: "Needs" })).body;
  const food = (await post("categories", { name: "Food", groupId: group.id })).body.category.id;
  const categoryId = canonicalCreditCardPaymentCategoryId(card);
  const purchase = { accountId: bank, categoryId: food, amountCents: -500, date: "2026-10-03", payeeName: "Shop" };
  const bill = { accountId: bank, categoryId: food, name: "Power", amountCents: -500, cadence: "monthly", nextDueDate: "2026-10-03" };
  const { transaction } = (await post("transactions", purchase)).body;
  const billId = (await post("bills", bill)).body.bill.id;
  const steps = [{ tool: "create_transaction", args: { body: { ...purchase, categoryId } } }];
  const count = db.select().from(schema.changes).all().length;
  for (const [path, body, method] of [
    ["transactions", { ...purchase, categoryId }],
    ["transactions", { ...purchase, categoryId, accountId: card }],
    ["transactions/" + transaction.id, { categoryId }, "PATCH"],
    ["transactions/bulk-update", { transactionIds: [transaction.id], patch: { categoryId } }],
    ["bills", { ...bill, categoryId }],
    ["bills/" + billId, { categoryId }, "PATCH"],
    ["changes/preview", { steps }],
    ["changes", { requestId: crypto.randomUUID(), steps }],
  ] as const) expect(await post(path, body, method), path).toMatchObject({ status: 409, body: { code: "card_payment_category" } });
  expect(db.select().from(schema.changes).all()).toHaveLength(count);

  // A row an older version saved can still be edited, moved out, and never blocks another write.
  db.update(schema.transactions).set({ categoryId }).run();
  expect((await post("transactions/" + transaction.id, { notes: "Old" }, "PATCH")).status).toBe(200);
  expect((await post("transactions", purchase)).status).toBe(201);
  expect((await post("transactions/" + transaction.id, { categoryId: food }, "PATCH")).status).toBe(200);
  expect((await post("budget/assign", { month: "2026-10", categoryId, assignedCents: 100 })).status).toBe(200);
});
