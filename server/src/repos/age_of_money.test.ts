import { expect, test, vi } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { todayInTimezone } from "../time.ts";
import { computeAgeOfMoney } from "./age_of_money.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { testApp } from "../test_support.ts";

const at = 1_700_000_000_000;

const makeDb = (): Db => migratedTestDb();

function addAccount(db: Db, id: string, kind: schema.AccountKind = "checking") {
  db.insert(schema.accounts)
    .values({ id, name: id, kind, createdAt: at })
    .run();
}

function addTxn(
  db: Db,
  o: { id: string; accountId: string; amountCents: number; date: string; transferGroupId?: string | null; transferAccountId?: string | null; origin?: schema.TransactionOrigin },
) {
  db.insert(schema.transactions)
    .values({
      id: o.id,
      accountId: o.accountId,
      amountCents: o.amountCents,
      date: o.date,
      transferGroupId: o.transferGroupId ?? null,
      transferAccountId: o.transferAccountId ?? null,
      origin: o.origin ?? "manual",
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

const now = "2027-01-01";

test("simple inflow then outflow yields the day gap", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addTxn(db, { id: "in", accountId: "a1", amountCents: 100_00, date: "2026-01-01" });
  addTxn(db, { id: "out", accountId: "a1", amountCents: -50_00, date: "2026-01-11" });

  expect(computeAgeOfMoney(db, now)).toEqual({ days: 10 });
});

test("null when no outflow can be fully covered", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addTxn(db, { id: "in", accountId: "a1", amountCents: 100_00, date: "2026-01-01" });
  expect(computeAgeOfMoney(db, now)).toEqual({ days: null });

  addTxn(db, { id: "early-out", accountId: "a1", amountCents: -10_00, date: "2025-12-01" });
  expect(computeAgeOfMoney(db, now)).toEqual({ days: null });
});

test("average of covered outflow ages (multiple batches)", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addTxn(db, { id: "in1", accountId: "a1", amountCents: 100_00, date: "2026-01-01" });
  addTxn(db, { id: "out1", accountId: "a1", amountCents: -100_00, date: "2026-01-06" });
  addTxn(db, { id: "in2", accountId: "a1", amountCents: 100_00, date: "2026-01-10" });
  addTxn(db, { id: "out2", accountId: "a1", amountCents: -100_00, date: "2026-01-20" });
  addTxn(db, { id: "in3", accountId: "a1", amountCents: 100_00, date: "2026-01-25" });
  addTxn(db, { id: "out3", accountId: "a1", amountCents: -100_00, date: "2026-02-09" });

  expect(computeAgeOfMoney(db, now)).toEqual({ days: 10 });
});

test("card purchases do not age cash; paying the card does", () => {
  const db = makeDb();
  addAccount(db, "bank");
  addAccount(db, "card", "credit_card");
  addTxn(db, { id: "in", accountId: "bank", amountCents: 100_00, date: "2026-01-01" });
  addTxn(db, { id: "swipe", accountId: "card", amountCents: -40_00, date: "2026-01-03" });
  addTxn(db, { id: "pay-out", accountId: "bank", amountCents: -40_00, date: "2026-01-31", transferGroupId: "p", transferAccountId: "card" });
  addTxn(db, { id: "pay-in", accountId: "card", amountCents: 40_00, date: "2026-01-31", transferGroupId: "p", transferAccountId: "bank" });
  // Only the payment spends cash.
  expect(computeAgeOfMoney(db, now)).toEqual({ days: 30 });
});

test("excludes transfers between cash accounts", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addTxn(db, { id: "in", accountId: "a1", amountCents: 100_00, date: "2026-01-01" });
  addTxn(db, { id: "xfer", accountId: "a1", amountCents: -40_00, date: "2026-01-03", transferGroupId: "g" });
  addTxn(db, { id: "out", accountId: "a1", amountCents: -50_00, date: "2026-01-21" });

  expect(computeAgeOfMoney(db, now)).toEqual({ days: 20 });
});

test("household today includes an outflow after midnight IST", () => {
  const db = makeDb();
  addAccount(db, "bank");
  addTxn(db, { id: "income", accountId: "bank", amountCents: 1000, date: "2026-09-01" });
  addTxn(db, { id: "spend", accountId: "bank", amountCents: -500, date: "2026-09-11" });
  const today = todayInTimezone("Asia/Kolkata", new Date("2026-09-10T19:00:00Z"));
  expect(computeAgeOfMoney(db, today)).toEqual({ days: 10 });
  expect(computeAgeOfMoney(db, "2026-09-10")).toEqual({ days: null });
});

test("the age-of-money endpoint uses the household date near midnight", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-09-10T19:00:00Z"));
    const db = makeDb();
    addAccount(db, "bank");
    addTxn(db, { id: "income", accountId: "bank", amountCents: 1000, date: "2026-09-01" });
    addTxn(db, { id: "spend", accountId: "bank", amountCents: -500, date: "2026-09-11" });
    db.update(schema.settings).set({ timezone: "Asia/Kolkata" }).run();
    const { app } = testApp({}, db);
    const response = await app.request("/api/v1/reports/age-of-money");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ asOf: "2026-09-11", days: 10 });
  } finally {
    vi.useRealTimers();
  }
});
