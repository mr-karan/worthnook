import { eq } from "drizzle-orm";
import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { anchorFor, billLedger, stepDue } from "./schedule.ts";

test.each([
  ["weekly", null, "2026-01-31", "2026-02-07"],
  ["monthly", 31, "2026-01-31", "2026-02-28"],
  ["monthly", 31, "2026-02-28", "2026-03-31"],
  ["monthly", 31, "2026-03-31", "2026-04-30"],
  ["monthly", 30, "2026-01-30", "2026-02-28"],
  ["quarterly", 31, "2026-01-31", "2026-04-30"],
  ["quarterly", 31, "2026-04-30", "2026-07-31"],
  ["yearly", 29, "2024-02-29", "2025-02-28"],
  ["yearly", 29, "2027-02-28", "2028-02-29"],
] as const)("one %s step (anchor %s) from %s is %s", (cadence, anchorDay, from, to) => {
  expect(stepDue({ cadence, anchorDay }, from)).toBe(to);
});

test("steps back as well as forward", () => {
  expect(stepDue({ cadence: "monthly", anchorDay: 31 }, "2026-03-31", -1)).toBe("2026-02-28");
  expect(stepDue({ cadence: "weekly", anchorDay: null }, "2026-03-04", -2)).toBe("2026-02-18");
});

test("the anchor is the first due date's day, and weekly has none", () => {
  expect(anchorFor("monthly", "2026-01-31", undefined)).toBe(31);
  expect(anchorFor("yearly", "2026-01-31", 15)).toBe(15);
  expect(anchorFor("weekly", "2026-01-31", 15)).toBeNull();
});

function ledgerDb() {
  const db = migratedTestDb();
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "card", name: "Card", kind: "credit_card" }]).run();
  return db;
}

function row(db: ReturnType<typeof ledgerDb>, over: Partial<typeof schema.transactions.$inferInsert> & { id: string; date: string }) {
  db.insert(schema.transactions).values({ accountId: "bank", payeeName: "ACT Fibernet", amountCents: -1_085_00, ...over }).run();
}

test("open occurrences run from nextDueDate through the horizon; paused and incoming schedules are left out", () => {
  const db = ledgerDb();
  db.insert(schema.recurrences).values([
    { id: "gym", name: "Gym", accountId: "bank", amountCents: -100, cadence: "weekly", nextDueDate: "2026-03-02" },
    { id: "paused", name: "Paused", accountId: "bank", amountCents: -100, cadence: "monthly", nextDueDate: "2026-03-05", active: false },
    { id: "salary", name: "Salary", accountId: "bank", amountCents: 100, cadence: "monthly", nextDueDate: "2026-03-01" },
  ]).run();
  expect(billLedger(db, "2026-03-20", "2026-03-20").open.map((o) => `${o.bill.id}:${o.dueDate}`))
    .toEqual(["gym:2026-03-02", "gym:2026-03-09", "gym:2026-03-16"]);
});

test("an unlinked row with the bill's account, payee and amount settles the oldest unpaid occurrence", () => {
  const db = ledgerDb();
  db.insert(schema.recurrences).values({
    id: "act", name: "ACT", payeeName: "ACT Fibernet", accountId: "bank", amountCents: -1_085_00,
    cadence: "monthly", nextDueDate: "2026-03-10", anchorDay: 10,
  }).run();
  row(db, { id: "before-cycle", date: "2026-02-10" });
  row(db, { id: "paid", date: "2026-03-08", payeeName: "  act   FIBERNET " });
  row(db, { id: "other-account", date: "2026-03-09", accountId: "card" });
  row(db, { id: "refund", date: "2026-03-09", amountCents: 1_085_00 });
  row(db, { id: "transfer", date: "2026-03-07", transferGroupId: "move", transferAccountId: "card" });
  row(db, { id: "linked", date: "2026-03-09" });
  db.insert(schema.recurrences).values({ id: "other", name: "Other", accountId: "bank", amountCents: -1, cadence: "yearly", nextDueDate: "2027-01-01" }).run();
  db.update(schema.transactions).set({ recurrenceId: "other" }).where(eq(schema.transactions.id, "linked")).run();

  const ledger = billLedger(db, "2026-04-30", "2026-03-10");
  expect(ledger.matches.get("act")).toEqual(["paid"]);
  expect(ledger.open.filter((o) => o.bill.id === "act").map((o) => o.dueDate)).toEqual(["2026-04-10"]);

  row(db, { id: "same-cycle", date: "2026-03-09" });
  const ambiguous = billLedger(db, "2026-04-30", "2026-03-10");
  expect(ambiguous.matches.size).toBe(0);
  expect(ambiguous.open[0]?.paymentOptions?.map(p => p.id)).toEqual(["paid", "same-cycle"]);
  expect(ambiguous.open[1]?.paymentOptions).toBeUndefined();
});

test("a payment matching two identical subscriptions settles neither", () => {
  const db = ledgerDb();
  db.insert(schema.recurrences).values([
    { id: "a", name: "A", payeeName: "ACT Fibernet", accountId: "bank", amountCents: -1_085_00, cadence: "monthly", nextDueDate: "2026-03-10" },
    { id: "b", name: "B", payeeName: "ACT Fibernet", accountId: "bank", amountCents: -1_085_00, cadence: "monthly", nextDueDate: "2026-03-12" },
  ]).run();
  row(db, { id: "paid", date: "2026-03-01" });
  const ledger = billLedger(db, "2026-03-31", "2026-03-31");
  expect(ledger.matches.size).toBe(0);
  expect(ledger.open.map((o) => o.bill.id)).toEqual(["a", "b"]);
});

test("two payments inside one cycle settle neither, however late they are", () => {
  const db = ledgerDb();
  db.insert(schema.recurrences).values({
    id: "act", name: "ACT Fibernet", accountId: "bank", amountCents: -1_085_00, cadence: "monthly", nextDueDate: "2026-01-10", anchorDay: 10,
  }).run();
  row(db, { id: "first", date: "2026-02-20" });
  row(db, { id: "second", date: "2026-03-05" });
  expect(billLedger(db, "2026-03-05", "2026-03-05").matches.size).toBe(0);
});

test.each([
  ["weekly", "2026-02-07", "2026-02-08"],
  ["monthly", "2026-02-28", "2026-03-01"],
  ["quarterly", "2026-04-30", "2026-05-01"],
  ["yearly", "2027-01-31", "2027-02-01"],
] as const)("late %s payments on either side of a cycle end settle two dates, a tie settles neither", (cadence, end, after) => {
  const db = ledgerDb();
  db.insert(schema.recurrences).values({
    id: "act", name: "ACT Fibernet", accountId: "bank", amountCents: -1_085_00,
    cadence, nextDueDate: "2026-01-31", anchorDay: cadence === "weekly" ? null : 31,
  }).run();
  row(db, { id: "first", date: end });
  row(db, { id: "second", date: after });
  const matches = () => billLedger(db, after, after).matches.get("act");
  expect(matches()).toEqual(["first", "second"]);
  db.update(schema.transactions).set({ date: end }).where(eq(schema.transactions.id, "second")).run();
  expect(matches()).toBeUndefined();
});

test.each([
  ["biweekly", null, "2026-01-31", "2026-02-14"],
  ["semiannual", 31, "2026-08-31", "2027-02-28"],
  ["semiannual", 31, "2027-02-28", "2027-08-31"],
] as const)("one %s step (anchor %s) from %s is %s", (cadence, anchorDay, from, to) => {
  expect(stepDue({ cadence, anchorDay }, from)).toBe(to);
});

test("a one-off falls due once, and nothing falls due after an end date", () => {
  const db = ledgerDb();
  const bill = { accountId: "bank", amountCents: -100 };
  db.insert(schema.recurrences).values([
    { ...bill, id: "deposit", name: "Deposit", cadence: "once", nextDueDate: "2026-03-05" },
    { ...bill, id: "emi", name: "EMI", cadence: "monthly", nextDueDate: "2026-03-10", endDate: "2026-05-10" },
    { ...bill, id: "fees", name: "Fees", cadence: "biweekly", nextDueDate: "2026-03-01", endDate: "2026-03-28" },
  ]).run();
  expect(billLedger(db, "2027-03-31", "2026-03-01").open.map((o) => `${o.bill.id}:${o.dueDate}`))
    .toEqual(["fees:2026-03-01", "deposit:2026-03-05", "emi:2026-03-10", "fees:2026-03-15", "emi:2026-04-10", "emi:2026-05-10"]);
});

test("a one-off is settled by one charge up to a month early, and a later one is not another payment", () => {
  const db = ledgerDb();
  db.insert(schema.recurrences).values({ id: "once", name: "ACT Fibernet", accountId: "bank", amountCents: -1_085_00, cadence: "once", nextDueDate: "2026-03-10" }).run();
  row(db, { id: "long-before", date: "2026-02-10" });
  expect(billLedger(db, "2026-12-31", "2026-03-01").open).toHaveLength(1);
  row(db, { id: "early", date: "2026-02-20" });
  row(db, { id: "months-later", date: "2026-06-20" });
  const ledger = billLedger(db, "2026-12-31", "2026-12-31");
  expect(ledger.matches.get("once")).toEqual(["early"]);
  expect(ledger.open).toEqual([]);
});

test("charges after a bill's last payment are not counted as payments of it", () => {
  const db = ledgerDb();
  db.insert(schema.recurrences).values({ id: "emi", name: "ACT Fibernet", accountId: "bank", amountCents: -1_085_00, cadence: "monthly",
    nextDueDate: "2026-03-10", endDate: "2026-04-10" }).run();
  for (const date of ["2026-03-10", "2026-04-10", "2026-05-10"]) row(db, { id: date, date });
  expect(billLedger(db, "2026-12-31", "2026-12-31").matches.get("emi")).toEqual(["2026-03-10", "2026-04-10"]);
});
