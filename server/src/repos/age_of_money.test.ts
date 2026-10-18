import { createApp } from "../app.ts";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test, vi } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { todayInTimezone } from "../time.ts";
import { computeAgeOfMoney } from "./age_of_money.ts";
import { memoryDatabase } from "../db/test_database.ts";

const at = 1_700_000_000_000;

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

function addAccount(db: Db, id: string, onBudget = true, kind = "checking") {
  db.insert(schema.accounts)
    .values({ id, name: id, onBudget, kind, createdAt: at })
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
  addAccount(db, "card", true, "credit_card");
  addTxn(db, { id: "in", accountId: "bank", amountCents: 100_00, date: "2026-01-01" });
  addTxn(db, { id: "swipe", accountId: "card", amountCents: -40_00, date: "2026-01-03" });
  addTxn(db, { id: "pay-out", accountId: "bank", amountCents: -40_00, date: "2026-01-31", transferGroupId: "p", transferAccountId: "card" });
  addTxn(db, { id: "pay-in", accountId: "card", amountCents: 40_00, date: "2026-01-31", transferGroupId: "p", transferAccountId: "bank" });
  // Only the payment spends cash.
  expect(computeAgeOfMoney(db, now)).toEqual({ days: 30 });
});

test("matches the reference on the reconciliation ledger: 71 days", () => {
  // The reference figure for the same rows is 71 days.
  const db = makeDb();
  addAccount(db, "bank");
  addAccount(db, "card", true, "credit_card");
  const bank: Array<[string, number]> = [
    ["2026-07-01", 150000], ["2026-07-05", -40000], ["2026-07-18", -3200], ["2026-07-22", -2400], ["2026-07-25", -999],
    ["2026-08-01", 150000], ["2026-08-05", -40000], ["2026-08-17", -4100], ["2026-08-22", -2750], ["2026-08-25", -999],
    ["2026-09-01", 150000], ["2026-09-05", -40000], ["2026-09-16", -3600], ["2026-09-22", -3100], ["2026-09-25", -999],
    ["2026-10-01", 150000], ["2026-10-05", -40000], ["2026-10-12", -2900], ["2026-10-14", -1800],
  ];
  const card: Array<[string, number]> = [
    ["2026-07-10", -7800], ["2026-07-15", -2600], ["2026-07-27", -1200], ["2026-08-09", -8400], ["2026-08-16", -3400],
    ["2026-08-30", -900], ["2026-09-08", -9100], ["2026-09-12", 1000], ["2026-09-19", -2900], ["2026-10-08", -6900], ["2026-10-16", -850],
  ];
  bank.forEach(([date, rupees], i) => addTxn(db, { id: `b${i}`, accountId: "bank", amountCents: rupees * 100, date }));
  card.forEach(([date, rupees], i) => addTxn(db, { id: `c${i}`, accountId: "card", amountCents: rupees * 100, date }));
  addTxn(db, { id: "pay-out", accountId: "bank", amountCents: -10000_00, date: "2026-09-28", transferGroupId: "p", transferAccountId: "card" });
  addTxn(db, { id: "pay-in", accountId: "card", amountCents: 10000_00, date: "2026-09-28", transferGroupId: "p", transferAccountId: "bank" });
  expect(computeAgeOfMoney(db, "2026-10-18")).toEqual({ days: 71 });
});

test("excludes transfers and off-budget accounts", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addAccount(db, "off", false);
  addTxn(db, { id: "in", accountId: "a1", amountCents: 100_00, date: "2026-01-01" });
  addTxn(db, { id: "xfer", accountId: "a1", amountCents: -40_00, date: "2026-01-03", transferGroupId: "g" });
  addTxn(db, { id: "offout", accountId: "off", amountCents: -40_00, date: "2026-01-04" });
  addTxn(db, { id: "out", accountId: "a1", amountCents: -50_00, date: "2026-01-21" });

  expect(computeAgeOfMoney(db, now)).toEqual({ days: 20 });
});

test("excludes reconciliation adjustments from cash age", () => {
  const db = makeDb();
  addAccount(db, "a1");
  addTxn(db, { id: "in", accountId: "a1", amountCents: 100_00, date: "2026-01-01" });
  addTxn(db, { id: "checkpoint", accountId: "a1", amountCents: -100_00, date: "2026-01-05", origin: "reconcile" });
  addTxn(db, { id: "out", accountId: "a1", amountCents: -50_00, date: "2026-01-11" });
  expect(computeAgeOfMoney(db, now)).toEqual({ days: 10 });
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
    const app = createApp({ db, config: {
      version: "test", revision: "test", dataDir: ":memory:", dbPath: ":memory:",
      timezone: "Asia/Kolkata", defaultCurrency: "INR", currencyMinorDigits: 2,
      host: "127.0.0.1", port: 8807, requireAuth: false,
      modelBaseUrl: "http://127.0.0.1:1", modelId: "test",
      modelParserReasoningEffort: "none", modelTimeoutMs: 1000,
      rateLimit: { aiPerMinute: 0, aiConcurrent: 0 }, trustProxy: false,
      webSession: { trustedOrigins: [], secureCookies: false },
      ai: { enabled: false }, transcribe: null, backup: null,
    } });
    const response = await app.request("/api/v1/standing");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ runway: { ageOfMoneyDays: 10 } });
  } finally {
    vi.useRealTimers();
  }
});
