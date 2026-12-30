import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createSession } from "../auth/sessions.ts";
import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

function makeApp() {
  const { app, db } = testApp();
  db.insert(schema.accounts).values([
    { id: "bank", name: "HDFC Savings", kind: "savings", openingBalanceCents: 50_000_00, sortOrder: 0 },
    { id: "card", name: "HDFC Millennia", kind: "credit_card", paymentDueDay: 23, sortOrder: 1 },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Bills" }).run();
  db.insert(schema.categories).values([
    { id: "subs", groupId: "g", name: "Subscriptions" },
    { id: "net", groupId: "g", name: "Internet" },
    { id: "rent", groupId: "g", name: "Rent" },
  ]).run();
  return { app, db };
}

const netflix = { name: "Netflix", payeeName: "Netflix", accountId: "card", categoryId: "subs", amountCents: -649_00, cadence: "monthly", nextDueDate: "2027-01-31" };

async function createBill(app: ReturnType<typeof makeApp>["app"], body: Record<string, unknown>) {
  const res = await send(app, "POST", "/api/v1/bills", body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.bill as { id: string } & Record<string, unknown>;
}

function availableOf(plan: any, categoryId: string): number {
  return plan.groups.flatMap((g: any) => g.categories).find((c: any) => c.categoryId === categoryId).availableCents;
}

test("a bill defaults its reminder, autopay and anchor, carries its names, and PATCH keeps omitted fields", async () => {
  const { app } = makeApp();
  const created = await send(app, "POST", "/api/v1/bills", netflix);
  expect(created.status).toBe(201);
  expect(created.headers.get("location")).toBe(`/api/v1/bills/${created.body.bill.id}`);
  expect(created.body.bill).toMatchObject({
    ...netflix, anchorDay: 31, autopay: false, remindDaysBefore: 2, active: true, notes: null,
    accountName: "HDFC Millennia", categoryName: "Subscriptions",
  });
  const id = created.body.bill.id;
  const paused = await send(app, "PATCH", `/api/v1/bills/${id}`, { active: false, autopay: true });
  expect(paused.body.bill).toMatchObject({ active: false, autopay: true, anchorDay: 31, amountCents: -649_00 });
  const moved = await send(app, "PATCH", `/api/v1/bills/${id}`, { nextDueDate: "2027-01-15" });
  expect(moved.body.bill).toMatchObject({ nextDueDate: "2027-01-15", anchorDay: 15 });
  const weekly = await send(app, "PATCH", `/api/v1/bills/${id}`, { cadence: "weekly" });
  expect(weekly.body.bill).toMatchObject({ cadence: "weekly", anchorDay: null });
});

test("the list puts active bills first, then soonest due, then by name", async () => {
  const { app } = makeApp();
  await createBill(app, { ...netflix, name: "Zee5", nextDueDate: "2026-12-10" });
  await createBill(app, { ...netflix, name: "Apple", nextDueDate: "2026-12-10" });
  await createBill(app, { ...netflix, name: "Paused", nextDueDate: "2026-12-01", active: false });
  await createBill(app, { ...netflix, name: "Later", nextDueDate: "2026-12-20" });
  const { body } = await send(app, "GET", "/api/v1/bills");
  expect(body.bills.map((b: any) => b.name)).toEqual(["Apple", "Zee5", "Later", "Paused"]);
});

test("bad shapes are 400, missing references are 422, unknown bills are 404", async () => {
  const { app } = makeApp();
  for (const body of [
    { ...netflix, cadence: "daily" },
    { ...netflix, amountCents: 0 },
    { ...netflix, nextDueDate: "2026-02-30" },
    { ...netflix, remindDaysBefore: 31 },
    { ...netflix, interval: 2 },
  ]) {
    expect((await send(app, "POST", "/api/v1/bills", body)).status, JSON.stringify(body)).toBe(400);
  }
  const missing = await send(app, "POST", "/api/v1/bills", { ...netflix, accountId: "gone" });
  expect(missing.status).toBe(422);
  expect(missing.body.error).toContain("accountId references missing entity gone");
  const missingCategory = await send(app, "POST", "/api/v1/bills", { ...netflix, categoryId: "gone" });
  expect(missingCategory.status).toBe(422);
  expect((await send(app, "PATCH", "/api/v1/bills/nope", { active: false })).status).toBe(404);
  expect((await send(app, "POST", "/api/v1/bills/nope/mark-paid", {})).status).toBe(404);
});

test("deleting a bill keeps the rows it booked and unlinks them", async () => {
  const { app, db } = makeApp();
  const { id } = await createBill(app, netflix);
  expect((await send(app, "POST", `/api/v1/bills/${id}/mark-paid`, { date: "2026-12-01" })).status).toBe(201);
  expect((await send(app, "DELETE", `/api/v1/bills/${id}`)).status).toBe(200);
  expect(db.select().from(schema.transactions).all()).toMatchObject([{ recurrenceId: null, amountCents: -649_00, origin: "recurrence" }]);
  expect((await send(app, "DELETE", `/api/v1/bills/${id}`)).status).toBe(404);
});

test("mark-paid books the payment, learns the payee, clamps the next due date, and moves balance and envelope", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, { ...netflix, accountId: "bank", nextDueDate: "2027-01-31", notes: "Family plan" });
  const before = (await send(app, "GET", "/api/v1/budget/plan?month=2026-12")).body;

  const paid = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, {});
  expect(paid.status).toBe(201);
  expect(paid.body.transaction).toMatchObject({
    accountId: "bank", categoryId: "subs", payeeName: "Netflix", amountCents: -649_00, date: "2026-12-06",
    notes: "Family plan", cleared: true, origin: "recurrence", recurrenceId: bill.id,
  });
  expect(paid.body.bill.nextDueDate).toBe("2027-02-28");
  const again = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { date: "2026-12-06", notes: null });
  expect(again.body.transaction.notes).toBeNull();
  expect(again.body.bill.nextDueDate).toBe("2027-03-31");

  expect(db.select().from(schema.payeeCategories).all()).toMatchObject([{ normalizedPayee: "netflix", categoryId: "subs" }]);
  const account = (await send(app, "GET", "/api/v1/accounts/bank")).body.account;
  expect(account.balanceCents).toBe(50_000_00 - 2 * 649_00);
  const after = (await send(app, "GET", "/api/v1/budget/plan?month=2026-12")).body;
  expect(availableOf(after, "subs") - availableOf(before, "subs")).toBe(-2 * 649_00);
});

test("undoing mark-paid removes the payment and makes the bill due again", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, { ...netflix, accountId: "bank", nextDueDate: "2026-12-01" });
  const paid = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, {});
  expect(paid.body.changeId).toEqual(expect.any(Number));
  expect((await send(app, "POST", "/api/v1/changes/undo", { id: paid.body.changeId })).status).toBe(200);
  expect(db.select().from(schema.recurrences).all()).toMatchObject([{ nextDueDate: "2026-12-01" }]);
  expect(db.select().from(schema.transactions).all().some((row) => row.recurrenceId === bill.id)).toBe(false);
});

test("mark-paid with a retry id books once", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, netflix);
  const id = crypto.randomUUID();
  const first = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { id, amountCents: -699_00, accountId: "bank" });
  expect(first.status).toBe(201);
  expect(first.body.transaction).toMatchObject({ id, amountCents: -699_00, accountId: "bank" });
  const retry = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { id, amountCents: -699_00, accountId: "bank" });
  expect(retry.status).toBe(200);
  // The retry changed nothing, so there is nothing of its own to undo.
  expect(retry.body).toEqual({ ...first.body, changeId: null });
  expect(db.select().from(schema.transactions).all()).toHaveLength(1);
  expect(retry.body.bill.nextDueDate).toBe("2027-02-28");
});

test("mark-paid refuses a reused id, a flipped sign and a link with extra fields", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, netflix);
  db.insert(schema.transactions).values({ id: "11111111-1111-4111-8111-111111111111", accountId: "card", amountCents: -1, date: "2026-12-01" }).run();
  const reused = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { id: "11111111-1111-4111-8111-111111111111" });
  expect(reused.status).toBe(409);
  expect(reused.body.code).toBe("transaction_id_conflict");
  expect((await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { amountCents: 649_00 })).status).toBe(400);
  expect((await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { transactionId: "x", amountCents: -1 })).status).toBe(400);
  expect((await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { id: "not-a-uuid" })).status).toBe(400);
  expect((await send(app, "GET", "/api/v1/bills")).body.bills[0].nextDueDate).toBe("2027-01-31");
});

test("mark-paid links a stored row once and refuses a row paying another bill", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, netflix);
  const other = await createBill(app, { ...netflix, name: "Prime", payeeName: "Prime" });
  const row = (await send(app, "POST", "/api/v1/transactions", {
    accountId: "card", categoryId: "subs", payeeName: "Netflix", amountCents: -649_00, date: "2026-12-02",
  })).body.transaction;

  const linked = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { transactionId: row.id });
  expect(linked.status).toBe(200);
  expect(linked.body.transaction).toMatchObject({ id: row.id, recurrenceId: bill.id, origin: "manual" });
  expect(linked.body.bill.nextDueDate).toBe("2027-02-28");
  const relinked = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { transactionId: row.id });
  expect(relinked.status).toBe(200);
  expect(relinked.body.bill.nextDueDate).toBe("2027-02-28");

  const elsewhere = await send(app, "POST", `/api/v1/bills/${other.id}/mark-paid`, { transactionId: row.id });
  expect(elsewhere.status).toBe(409);
  expect(elsewhere.body.code).toBe("transaction_linked_elsewhere");
  expect((await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { transactionId: "gone" })).status).toBe(404);
  expect(db.select().from(schema.transactions).where(eq(schema.transactions.id, row.id)).get()?.recurrenceId).toBe(bill.id);
});

test("the summary splits the month into overdue, due soon, upcoming and paid, and its totals add up", async () => {
  const { app } = makeApp();
  await send(app, "POST", "/api/v1/budget/assign", { categoryId: "subs", month: "2026-12", assignedCents: 1_000_00 });
  await send(app, "POST", "/api/v1/budget/assign", { categoryId: "net", month: "2026-12", assignedCents: 2_000_00 });
  await send(app, "POST", "/api/v1/budget/assign", { categoryId: "rent", month: "2026-12", assignedCents: 32_000_00 });
  const rent = await createBill(app, { name: "Rent", payeeName: "Landlord", accountId: "bank", categoryId: "rent", amountCents: -32_000_00, cadence: "monthly", nextDueDate: "2026-12-03" });
  const act = await createBill(app, { name: "ACT Fibernet", accountId: "bank", categoryId: "net", amountCents: -1_085_00, cadence: "monthly", nextDueDate: "2026-12-13", remindDaysBefore: 3 });
  await createBill(app, { ...netflix, nextDueDate: "2026-12-18" });
  const icloud = await createBill(app, { name: "Apple iCloud+", accountId: "card", categoryId: "subs", amountCents: -219_00, cadence: "monthly", nextDueDate: "2026-12-04" });
  await createBill(app, { name: "Cult.fit", accountId: "card", categoryId: "subs", amountCents: -1_499_00, cadence: "monthly", nextDueDate: "2026-11-28" });
  await createBill(app, { name: "Insurance", accountId: "bank", amountCents: -24_000_00, cadence: "yearly", nextDueDate: "2027-03-01" });
  await createBill(app, { name: "Old gym", accountId: "bank", amountCents: -500_00, cadence: "monthly", nextDueDate: "2026-12-05", active: false });

  expect((await send(app, "POST", `/api/v1/bills/${rent.id}/mark-paid`, { date: "2026-12-03" })).status).toBe(201);
  // Booked by hand, never marked paid: the payee and account still settle it.
  await send(app, "POST", "/api/v1/transactions", { accountId: "card", categoryId: "subs", payeeName: "apple icloud+", amountCents: -219_00, date: "2026-12-04" });

  const { status, body } = await send(app, "GET", "/api/v1/bills/summary");
  expect(status).toBe(200);
  expect(body).toMatchObject({ month: "2026-12", today: "2026-12-06", period: { startDate: "2026-12-01", endDate: "2026-12-31" } });

  expect(body.dueSoon.map((r: any) => [r.bill.name, r.dueDate, r.status, r.daysUntilDue])).toEqual([
    ["Cult.fit", "2026-11-28", "overdue", -8],
    ["ACT Fibernet", "2026-12-13", "due_soon", 7],
  ]);
  expect(body.upcoming.map((r: any) => [r.bill.name, r.dueDate, r.status])).toEqual([
    ["Netflix", "2026-12-18", "upcoming"],
    ["Cult.fit", "2026-12-28", "upcoming"],
  ]);
  expect(body.paidThisMonth.map((r: any) => [r.bill.id, r.paidDate, r.paidAmountCents, r.matchedBy, r.accountName])).toEqual([
    [rent.id, "2026-12-03", 32_000_00, "linked", "HDFC Savings"],
    [icloud.id, "2026-12-04", 219_00, "payee", "HDFC Millennia"],
  ]);

  // Subscriptions held 1,000 and iCloud took 219: 781 left for Cult.fit (overdue, first), then Netflix.
  const subs = Object.fromEntries([...body.dueSoon, ...body.upcoming].filter((r: any) => r.bill.categoryId === "subs")
    .map((r: any) => [`${r.bill.name}:${r.dueDate}`, [r.envelopeAvailableCents, r.covered, r.shortCents]]));
  expect(subs).toEqual({
    "Cult.fit:2026-11-28": [781_00, false, 718_00],
    "Netflix:2026-12-18": [781_00, false, 649_00],
    "Cult.fit:2026-12-28": [781_00, false, 1_499_00],
  });
  const actRow = body.dueSoon.find((r: any) => r.bill.id === act.id);
  expect(actRow).toMatchObject({ envelopeAvailableCents: 2_000_00, covered: true, shortCents: 0, categoryName: "Internet", accountName: "HDFC Savings", amountCents: 1_085_00 });

  expect(body.totals).toEqual({
    unpaidCents: 4_732_00,
    committedCents: 32_000_00 + 219_00 + 1_499_00 + 1_085_00 + 649_00 + 1_499_00,
    paidCents: 32_000_00 + 219_00,
    overdueCents: 1_499_00,
    dueSoonCents: 1_085_00,
    upcomingCents: 649_00 + 1_499_00,
  });
});

test("reminders cover bills due in the next 30 days and every card that owes money, never an overdue one", async () => {
  const { app } = makeApp();
  await send(app, "POST", "/api/v1/transactions", { accountId: "card", categoryId: "subs", payeeName: "Amazon", amountCents: -4_200_00, date: "2026-12-01" });
  const act = await createBill(app, { name: "ACT Fibernet", accountId: "bank", categoryId: "net", amountCents: -1_085_00, cadence: "monthly", nextDueDate: "2026-12-08", remindDaysBefore: 3 });
  const late = await createBill(app, { name: "Overdue", accountId: "bank", amountCents: -100_00, cadence: "yearly", nextDueDate: "2026-12-01" });
  const edge = await createBill(app, { name: "Edge", accountId: "bank", amountCents: -100_00, cadence: "yearly", nextDueDate: "2027-01-04", remindDaysBefore: 0 });
  await createBill(app, { name: "Far", accountId: "bank", amountCents: -100_00, cadence: "yearly", nextDueDate: "2027-01-05" });

  const { body } = await send(app, "GET", "/api/v1/bills/summary");
  expect(body.reminders.map((r: any) => [r.id, r.kind, r.dueDate, r.remindDate, r.amountCents, r.covered, r.shortCents])).toEqual([
    [`bill:${act.id}:2026-12-08`, "bill", "2026-12-08", "2026-12-06", 1_085_00, false, 1_085_00],
    ["card:card:2026-12-23", "card", "2026-12-23", "2026-12-20", 4_200_00, false, 4_200_00],
    [`bill:${edge.id}:2027-01-04`, "bill", "2027-01-04", "2027-01-04", 100_00, false, 100_00],
  ]);
  expect(body.reminders[1]).toMatchObject({ sourceId: "card", title: "HDFC Millennia payment", categoryName: "HDFC Millennia" });
  expect(body.dueSoon.map((r: any) => r.bill.id)).toContain(late.id);
});

test("the summary reads any month and checks its query", async () => {
  const { app } = makeApp();
  await createBill(app, { ...netflix, nextDueDate: "2026-12-18" });
  const jan = (await send(app, "GET", "/api/v1/bills/summary?month=2027-01")).body;
  expect(jan.upcoming.map((r: any) => r.dueDate)).toEqual(["2027-01-18"]);
  expect(jan.totals.committedCents).toBe(649_00);
  const nov = (await send(app, "GET", "/api/v1/bills/summary?month=2026-11")).body;
  expect(nov.totals.committedCents).toBe(0);
  expect((await send(app, "GET", "/api/v1/bills/summary?month=2026-13")).status).toBe(400);
  expect((await send(app, "GET", "/api/v1/bills/summary?asOf=2026-12-01")).status).toBe(400);
});

test("a small purchase at the same merchant leaves the subscription due everywhere", async () => {
  const { app } = makeApp();
  const bill = await createBill(app, { ...netflix, nextDueDate: "2026-12-08" });
  const purchase = await send(app, "POST", "/api/v1/transactions", {
    accountId: "card", categoryId: "subs", payeeName: "Netflix", amountCents: -100, date: "2026-12-05",
  });
  expect(purchase.status).toBe(201);
  const { body } = await send(app, "GET", "/api/v1/bootstrap");
  expect(body.bills.paidThisMonth).toEqual([]);
  expect(body.bills.dueSoon).toMatchObject([{ bill: { id: bill.id }, amountCents: 649_00 }]);
  expect(body.bills.reminders).toContainEqual(expect.objectContaining({ sourceId: bill.id }));
  expect(body.budget.groups).toContainEqual(expect.objectContaining({
    categories: expect.arrayContaining([expect.objectContaining({ categoryId: "subs", upcomingCents: 649_00 })]),
  }));
});

test("one weekly occurrence can be paid only once, in order, even from two devices", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, { ...netflix, cadence: "weekly", nextDueDate: "2026-12-06" });
  const path = `/api/v1/bills/${bill.id}/mark-paid`;
  const pay = (dueDate: string, id = crypto.randomUUID()) => send(app, "POST", path, { id, dueDate });
  expect((await pay("2026-12-13")).status).toBe(409);
  const id = crypto.randomUUID();
  expect((await pay("2026-12-06", id)).status).toBe(201);
  expect((await pay("2026-12-06", id)).status).toBe(200);
  expect((await pay("2026-12-06")).status).toBe(409);
  expect(db.select().from(schema.transactions).all()).toHaveLength(1);
  expect(db.select().from(schema.recurrences).get()?.nextDueDate).toBe("2026-12-13");
});

test("a refund cannot be linked as payment of an outgoing bill", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, netflix);
  db.insert(schema.transactions).values({ id: "refund", accountId: "card", categoryId: "subs", amountCents: 649_00, date: "2026-12-05" }).run();
  const result = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { transactionId: "refund" });
  expect(result.status).toBe(400);
  expect(db.select().from(schema.transactions).get()?.recurrenceId).toBeNull();
  expect(db.select().from(schema.recurrences).get()?.nextDueDate).toBe(netflix.nextDueDate);
});

test("a manual payment followed by Mark paid keeps both payments and advances two weeks", async () => {
  const { app } = makeApp();
  const bill = await createBill(app, { ...netflix, cadence: "weekly", nextDueDate: "2026-12-04" });
  await send(app, "POST", "/api/v1/transactions", {
    accountId: "card", categoryId: "subs", payeeName: "NETFLIX", amountCents: -649_00, date: "2026-12-04",
  });
  const summary = async () => (await send(app, "GET", "/api/v1/bills/summary")).body;
  const before = await summary();
  expect(before.dueSoon).toMatchObject([{ dueDate: "2026-12-11", canMarkPaid: true }]);
  expect(before.upcoming).toMatchObject([{ canMarkPaid: false }, { canMarkPaid: false }]);
  const paid = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { dueDate: "2026-12-11" });
  expect(paid.body.bill.nextDueDate).toBe("2026-12-18");
  const after = await summary();
  expect(after.paidThisMonth).toHaveLength(2);
  expect(after.totals).toMatchObject({ unpaidCents: 1298_00, paidCents: 1298_00, committedCents: before.totals.committedCents });
  expect(after.upcoming).toMatchObject([{ canMarkPaid: true }, { canMarkPaid: false }]);
});

test("editing a clamped February bill keeps the original 31st anchor", async () => {
  const { app } = makeApp();
  const bill = await createBill(app, netflix);
  const path = `/api/v1/bills/${bill.id}`;
  await send(app, "POST", path + "/mark-paid", {});
  await send(app, "PATCH", path, { name: "Family plan", nextDueDate: "2027-02-28" });
  const march = await send(app, "POST", path + "/mark-paid", { dueDate: "2027-02-28" });
  expect(march.body.bill.nextDueDate).toBe("2027-03-31");
});

test("linking a variable charge after a manual payment settles the next week only", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, { ...netflix, cadence: "weekly", nextDueDate: "2026-12-04" });
  db.insert(schema.transactions).values([
    { id: "first", accountId: "card", payeeName: "Netflix", amountCents: -649_00, date: "2026-12-04" },
    { id: "second", accountId: "card", payeeName: "Netflix", amountCents: -699_00, date: "2026-12-06" },
  ]).run();
  const path = `/api/v1/bills/${bill.id}/mark-paid`;
  const before = (await send(app, "GET", "/api/v1/bootstrap")).body.bills;
  expect(before.dueSoon[0].paymentOptions).toEqual([{ id: "second", date: "2026-12-06", amountCents: -699_00 }]);
  expect(before.upcoming[0].paymentOptions).toBeUndefined();
  const choice = { transactionId: "second", dueDate: "2026-12-11" };
  expect((await send(app, "POST", path, { ...choice, dueDate: "2026-12-18" })).status).toBe(409);
  expect((await send(app, "POST", path, { ...choice, id: crypto.randomUUID() })).status).toBe(400);
  const linked = await send(app, "POST", path, choice);
  expect((await send(app, "POST", path, choice)).status).toBe(200);
  expect(db.select().from(schema.transactions).all()).toHaveLength(2);
  expect(linked.body.bill.nextDueDate).toBe("2026-12-18");
  expect((await send(app, "POST", path, { transactionId: "first" })).body.bill.nextDueDate).toBe("2026-12-18");
  expect((await send(app, "GET", "/api/v1/bills/summary")).body.totals.paidCents).toBe(1348_00);
});

test("a linked expense cannot be turned into a refund or transferred out of paid spending", async () => {
  const { app } = makeApp();
  const bill = await createBill(app, { ...netflix, nextDueDate: "2026-12-06" });
  const { body } = await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, {});
  const path = "/api/v1/transactions/" + body.transaction.id;
  expect((await send(app, "PATCH", path, { amountCents: 649_00 })).status).toBe(409);
  expect((await send(app, "POST", path + "/convert-to-transfer", { counterpartAccountId: "bank" })).status).toBe(409);
  expect((await send(app, "GET", path)).body.transaction.amountCents).toBe(-649_00);
});

test("changing the payment's merchant cancels a pending choice, without creating another expense", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, { ...netflix, nextDueDate: "2026-12-06" });
  const row = await send(app, "POST", "/api/v1/transactions", {
    accountId: "card", payeeName: "Netflix", amountCents: -620_00, date: "2026-12-05",
  });
  const transactionId = row.body.transaction.id;
  await send(app, "PATCH", "/api/v1/transactions/" + transactionId, { payeeName: "Other" });
  expect((await send(app, "POST", `/api/v1/bills/${bill.id}/mark-paid`, { transactionId, dueDate: "2026-12-06" })).status).toBe(409);
  expect(db.select().from(schema.transactions).all()).toMatchObject([{ recurrenceId: null }]);
});

test("a transfer never pays a bill, and a bill named like a card payment stays an expense", async () => {
  const { app } = makeApp();
  const bill = await createBill(app, { name: "Card fee", payeeName: "Credit card payment", accountId: "bank", amountCents: -500_00, cadence: "monthly", nextDueDate: "2026-12-06" });
  const path = `/api/v1/bills/${bill.id}/mark-paid`;
  const transfer = await send(app, "POST", "/api/v1/transactions", { accountId: "bank", transferAccountId: "card", amountCents: -500_00, date: "2026-12-06" });
  expect((await send(app, "POST", path, { transactionId: transfer.body.transaction.id })).status).toBe(400);
  const paid = await send(app, "POST", path, {});
  expect(paid.body.transaction).toMatchObject({ recurrenceId: bill.id, transferGroupId: null });
});

test("a bill due today is due soon, not overdue, and an unreadable request does not pay it", async () => {
  const { app, db } = makeApp();
  const bill = await createBill(app, { ...netflix, nextDueDate: "2026-12-06" });
  const { body } = await send(app, "GET", "/api/v1/bills/summary");
  expect(body.dueSoon).toMatchObject([{ status: "due_soon", daysUntilDue: 0 }]);
  expect(body.totals).toMatchObject({ overdueCents: 0, dueSoonCents: 649_00 });
  expect((await app.request(`/api/v1/bills/${bill.id}/mark-paid`, { method: "POST", body: '{"dueDate":' })).status).toBe(400);
  expect(db.select().from(schema.transactions).all()).toEqual([]);
});

test("a bill due in the first days of next month is due soon at month end, outside this month's totals", async () => {
  vi.setSystemTime(new Date("2026-12-29T10:00:00Z"));
  const { app } = makeApp();
  const bill = await createBill(app, { ...netflix, nextDueDate: "2027-01-02" });
  await createBill(app, { ...netflix, name: "Later", payeeName: "Later", nextDueDate: "2027-01-06" });
  const { body } = await send(app, "GET", "/api/v1/bills/summary");
  expect(body.dueSoon.map((r: any) => [r.bill.id, r.dueDate, r.daysUntilDue])).toEqual([[bill.id, "2027-01-02", 4]]);
  expect(body.otherBills.map((b: any) => b.name)).toEqual(["Later"]);
  expect(body.totals).toMatchObject({ unpaidCents: 0, dueSoonCents: 0 });
  expect((await send(app, "GET", "/api/v1/bills/summary?month=2026-11")).body.dueSoon).toEqual([]);
});

test("the second person to pay a bill is told who paid it and when it is next due", async () => {
  const { app, db } = testApp({ requireAuth: true });
  const person = (name: string, role: "owner" | "member") => {
    const { token } = createSession(db, db.insert(schema.users).values({ id: name, name, username: name.toLowerCase(), role }).returning().get().id);
    return (path: string, body: unknown, method = "POST") => send(app, method, "/api/v1/" + path, body, { authorization: "Bearer " + token });
  };
  const asha = person("Asha", "owner"), ravi = person("Ravi", "member");
  const accountId = (await asha("accounts", { name: "Bank" })).body.account.id;
  const { id } = (await asha("bills", { name: "Rent", accountId, amountCents: -100_00, cadence: "monthly", nextDueDate: "2026-12-06" })).body.bill;
  const pay = (who: typeof asha) => who(`bills/${id}/mark-paid`, { dueDate: "2026-12-06" });
  expect((await pay(asha)).status).toBe(201);
  expect(await pay(ravi)).toMatchObject({ status: 409, body: { code: "bill_changed", error: "Asha already marked Rent paid. Next due 6 Jan 2027." } });
  expect((await pay(asha)).body.error).toBe("Rent was already marked paid. Next due 6 Jan 2027.");
  // An edited date is a change, not a payment.
  await asha(`bills/${id}`, { nextDueDate: "2027-02-06" }, "PATCH");
  expect((await ravi(`bills/${id}/mark-paid`, { dueDate: "2027-01-06" })).body.error).toMatch(/^This bill changed/);
});

test("skipping moves a bill on without a payment, once, and can be undone", async () => {
  const { app, db } = makeApp();
  const { id } = await createBill(app, { ...netflix, nextDueDate: "2026-11-30" });
  const skip = (dueDate: string) => send(app, "POST", `/api/v1/bills/${id}/skip`, { dueDate });
  const { status, body } = await skip("2026-11-30");
  expect(status).toBe(200);
  expect(body.bill).toMatchObject({ nextDueDate: "2026-12-30", active: true });
  expect(await skip("2026-11-30")).toMatchObject({ status: 409, body: { code: "bill_changed" } });
  expect(db.select().from(schema.transactions).all()).toEqual([]);
  expect((await send(app, "POST", "/api/v1/changes/undo", { id: body.changeId })).status).toBe(200);
  expect(db.select().from(schema.recurrences).get()).toMatchObject({ nextDueDate: "2026-11-30" });
  expect((await send(app, "POST", `/api/v1/bills/${id}/skip`, {})).status).toBe(400);
});

test("a skipped one-off ends, and Undo makes it due again", async () => {
  const { app } = makeApp();
  const { id } = await createBill(app, { ...netflix, cadence: "once", nextDueDate: "2026-12-08", endDate: "2027-12-08" });
  const { body } = await send(app, "POST", `/api/v1/bills/${id}/skip`, { dueDate: "2026-12-08" });
  expect(body.bill).toMatchObject({ active: false, nextDueDate: "2026-12-08", endDate: null });
  const summary = () => send(app, "GET", "/api/v1/bills/summary").then(({ body }) => body);
  expect(await summary()).toMatchObject({ dueSoon: [], otherBills: [{ id, ended: true }] });
  await send(app, "POST", "/api/v1/changes/undo", { id: body.changeId });
  expect((await summary()).dueSoon).toMatchObject([{ dueDate: "2026-12-08", bill: { id, active: true } }]);
});

test("a bill ends when its next date would pass the end date, and shows in no later month", async () => {
  const { app } = makeApp();
  const { id } = await createBill(app, { ...netflix, nextDueDate: "2026-12-10", endDate: "2027-01-31" });
  const march = await send(app, "GET", "/api/v1/bills/summary?month=2027-03");
  expect(march.body.upcoming).toEqual([]);
  const pay = (dueDate: string) => send(app, "POST", `/api/v1/bills/${id}/mark-paid`, { dueDate });
  expect((await pay("2026-12-10")).body.bill).toMatchObject({ active: true, nextDueDate: "2027-01-10" });
  expect((await pay("2027-01-10")).body.bill).toMatchObject({ active: false });
  expect((await pay("2027-01-10")).body.error).toBe("Netflix was already marked paid.");
  expect((await pay("2027-02-10")).status).toBe(409);
  // It can go on only with a later end date.
  const resume = (patch: Record<string, unknown>) => send(app, "PATCH", `/api/v1/bills/${id}`, { active: true, ...patch });
  expect(await resume({})).toMatchObject({ status: 400, body: { code: "invalid_end_date" } });
  expect((await resume({ endDate: null })).body.bill).toMatchObject({ active: true, nextDueDate: "2027-02-10" });
});

test("an end date before the next payment is refused", async () => {
  const { app } = makeApp();
  expect(await send(app, "POST", "/api/v1/bills", { ...netflix, endDate: "2027-01-30" })).toMatchObject({ status: 400, body: { code: "invalid_end_date" } });
  await createBill(app, { ...netflix, endDate: netflix.nextDueDate });
});
