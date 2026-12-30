import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";
import { deleteTransactions } from "../transactions/mutations.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
});
afterEach(() => { vi.useRealTimers(); });

async function setup(over: Record<string, unknown> = {}) {
  const { app, db } = testApp();
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  const call = async (method: string, path: string, body?: unknown) => {
    // Two saves in one millisecond would look unedited.
    vi.setSystemTime(Date.now() + 1);
    const res = await send(app, method, "/api/v1/" + path, body);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body;
  };
  const { id } = (await call("POST", "bills", { name: "Rent", accountId: "bank", amountCents: -100_00, cadence: "monthly", nextDueDate: "2026-12-01", ...over })).bill;
  const pay = async (body: Record<string, unknown> = {}) => (await call("POST", `bills/${id}/mark-paid`, body)).transaction.id as string;
  const remove = (transactionId: string) => call("DELETE", `transactions/${transactionId}`);
  const bill = () => db.select().from(schema.recurrences).where(eq(schema.recurrences.id, id)).get()!;
  const log = (date: string, amountCents = -100_00) => call("POST", "transactions", { accountId: "bank", payeeName: "Rent", amountCents, date });
  return { db, call, id, pay, remove, bill, log };
}

test("deleting an accidental payment makes the bill due again, says so first, and Undo puts both back", async () => {
  const { call, id, pay, remove, bill } = await setup();
  const payment = await pay();
  const paid = bill();
  expect(paid.nextDueDate).toBe("2027-01-01");
  const dueAgain = [{ billId: id, name: "Rent", dueDate: "2026-12-01" }];
  expect(await call("GET", `transactions/${payment}/delete-preview`)).toEqual({ removedIds: [payment], dueAgain });
  expect(bill()).toEqual(paid);
  const deleted = await remove(payment);
  expect(deleted.dueAgain).toEqual(dueAgain);
  expect(bill().nextDueDate).toBe("2026-12-01");
  expect((await call("GET", "bills/summary")).dueSoon).toMatchObject([{ dueDate: "2026-12-01", status: "overdue" }]);
  await call("POST", "changes/undo", { id: deleted.changeId });
  expect(bill()).toEqual(paid);
  expect((await remove(payment)).dueAgain).toEqual(dueAgain);
});

test("only the latest payment moves the bill back, and then the one before it does", async () => {
  const { pay, remove, bill } = await setup();
  const first = await pay(), second = await pay(), third = await pay();
  expect((await remove(first)).dueAgain).toEqual([]);
  expect(bill().nextDueDate).toBe("2027-03-01");
  expect((await remove(third)).dueAgain).toMatchObject([{ dueDate: "2027-02-01" }]);
  expect((await remove(second)).dueAgain).toMatchObject([{ dueDate: "2027-01-01" }]);
  expect(bill().nextDueDate).toBe("2027-01-01");
});

test("deleting several payments together moves back past all of them, in any order", async () => {
  const { db, pay, bill } = await setup();
  const ids = [await pay(), await pay(), await pay()];
  expect(deleteTransactions(db, ids.slice(1)).dueAgain).toMatchObject([{ dueDate: "2027-01-01" }]);
  expect(deleteTransactions(db, [ids[0]!]).dueAgain).toMatchObject([{ dueDate: "2026-12-01" }]);
  expect(bill().nextDueDate).toBe("2026-12-01");
});

test.each([["given another schedule", { cadence: "quarterly" }], ["moved by hand", { nextDueDate: "2027-03-01" }], ["paused", { active: false }]])("a bill %s since stays as it is", async (_, patch) => {
  const { call, id, pay, remove, bill } = await setup();
  const payment = await pay();
  await call("PATCH", "bills/" + id, patch);
  const edited = bill();
  expect((await remove(payment)).dueAgain).toEqual([]);
  expect(bill()).toEqual(edited);
});

test("a bill renamed or repriced since still falls due again, with its new name and amount", async () => {
  const { call, id, pay, remove, bill } = await setup();
  const { nextDueDate } = bill();
  const payment = await pay();
  await call("PATCH", "bills/" + id, { name: "Flat", amountCents: -900 });
  expect((await remove(payment)).dueAgain).toMatchObject([{ name: "Flat", dueDate: nextDueDate }]);
  expect(bill()).toMatchObject({ name: "Flat", amountCents: -900, nextDueDate });
});

test("a skip after the payment stays skipped, and one before it stays too", async () => {
  const { call, id, pay, remove, bill } = await setup();
  await call("POST", `bills/${id}/skip`, { dueDate: "2026-12-01" });
  const payment = await pay();
  await call("POST", `bills/${id}/skip`, { dueDate: "2027-02-01" });
  expect((await remove(payment)).dueAgain).toEqual([]);
  expect(bill().nextDueDate).toBe("2027-03-01");
  const next = await pay();
  await remove(next);
  expect(bill().nextDueDate).toBe("2027-03-01");
});

test("a deleted bill leaves nothing to move back", async () => {
  const { call, id, pay, remove } = await setup();
  const payment = await pay();
  await call("DELETE", "bills/" + id);
  expect((await remove(payment)).dueAgain).toEqual([]);
});

test("marking paid also confirms earlier charges, and each deletion moves back only its own date", async () => {
  const { log, pay, remove, bill } = await setup({ nextDueDate: "2026-11-01" });
  const { transaction } = await log("2026-11-01");
  const payment = await pay({ dueDate: "2026-12-01" });
  expect(bill().nextDueDate).toBe("2027-01-01");
  expect((await remove(payment)).dueAgain).toMatchObject([{ dueDate: "2026-12-01" }]);
  expect(bill().nextDueDate).toBe("2026-12-01");
  expect((await remove(transaction.id)).dueAgain).toMatchObject([{ dueDate: "2026-11-01" }]);
  expect(bill().nextDueDate).toBe("2026-11-01");
});

test("deleting a linked charge that settled a bill makes it due again; an ordinary purchase changes no bill", async () => {
  const { log, pay, remove, bill } = await setup();
  const { transaction } = await log("2026-12-02", -120_00);
  const other = await log("2026-12-03", -5_00);
  await pay({ transactionId: transaction.id, dueDate: "2026-12-01" });
  expect((await remove(other.transaction.id)).dueAgain).toEqual([]);
  expect((await remove(transaction.id)).dueAgain).toMatchObject([{ dueDate: "2026-12-01" }]);
  expect(bill().nextDueDate).toBe("2026-12-01");
});

test.each([["a one-off", { cadence: "once" }], ["a bill on its last payment", { endDate: "2026-12-20" }]])("%s ends when paid and is active again when the payment goes", async (_, over) => {
  const { call, pay, remove, bill } = await setup(over);
  const payment = await pay();
  expect(bill().active).toBe(false);
  const summary = await call("GET", "bills/summary");
  expect(summary).toMatchObject({ dueSoon: [], upcoming: [], otherBills: [], totals: { paidCents: 100_00, committedCents: 100_00 } });
  expect(summary.paidThisMonth).toHaveLength(1);
  expect((await remove(payment)).dueAgain).toMatchObject([{ dueDate: "2026-12-01" }]);
  expect(bill()).toMatchObject({ active: true, nextDueDate: "2026-12-01" });
});
