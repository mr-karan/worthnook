import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { cardCostsResponse } from "./reports_card_costs.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, timezone: "UTC" } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

const row = { origin: "statement", cleared: true } as const;
let seq = 0;
const charge = (accountId: string, date: string, amountCents: number, notes: string) =>
  ({ ...row, id: `r${++seq}`, accountId, date, amountCents, notes });

function seed(db: ReturnType<typeof makeApp>["db"]) {
  db.insert(schema.accounts).values([
    { id: "bank", name: "HDFC Savings", kind: "checking" },
    { id: "hdfc", name: "HDFC Card", kind: "credit_card", sortOrder: 1 },
    { id: "axis", name: "Axis Magnus", kind: "credit_card", sortOrder: 2 },
    { id: "plat", name: "Amex Platinum", kind: "credit_card", sortOrder: 3 },
  ]).run();
  db.insert(schema.transactions).values([
    charge("hdfc", "2026-08-12", -12_400_00, "FINANCE CHARGES"),
    charge("hdfc", "2026-08-12", -2_232_00, "IGST-VPS2526081234567-RATE 18.0 -27 (Ref# 09999999926081234567890)"),
    charge("hdfc", "2026-09-12", -8_810_00, "FINANCE CHARGES"),
    charge("hdfc", "2026-09-12", -1_585_80, "IGST-VPS2526091234567-RATE 18.0 -27 (Ref# 09999999926091234567890)"),
    charge("hdfc", "2026-09-14", -3_120_00, "CONSOLIDATED FCY MARKUP FEE"),
    charge("hdfc", "2026-09-14", -1_210_00, "1.75% on all DCC Txn"),
    charge("hdfc", "2026-10-01", -2_500_00, "ANNUAL FEE"),
    charge("hdfc", "2026-10-01", -450_00, "IGST-VPS2526101234567-RATE 18.0 -27 (Ref# 09999999926101234567890)"),
    charge("axis", "2026-08-20", -4_886_00, "Debit Interest"),
    charge("axis", "2026-08-20", -1_756_00, "Foreign Currency Transaction Fee"),
    charge("axis", "2026-08-20", -700_00, "DCC Markup"),
    charge("axis", "2026-08-20", -1_511_00, "GST"),
    charge("plat", "2026-09-26", -66_000_00, "MEMBERSHIP FEE"),
    charge("plat", "2026-09-26", -1_000_00, "LATE PAYMENT FEE"),
    charge("plat", "2026-09-26", -12_060_00, "GST/IGST@18%"),
    // A reversal nets against its kind.
    charge("plat", "2026-10-05", 400_00, "GST/IGST@18% REVERSAL"),
    // Not costs: spending, EMI principal and its conversion, interest a bank paid, and a payment.
    charge("hdfc", "2026-09-28", -75_964_34, "GOOGLE STORE"),
    charge("hdfc", "2026-10-01", 75_964_34, "AGGREGATOR EMI - OFFUS CREDIT"),
    charge("plat", "2026-10-02", -21_371_00, "INSTALLMENT PRINCIPAL AMOUNT 2 OF 6"),
    charge("bank", "2026-09-30", 1_234_00, "Credit Interest"),
    { ...charge("hdfc", "2026-09-20", 50_000_00, "PAYMENT RECEIVED FINANCE CHARGES WAIVER"), transferGroupId: "pay", transferAccountId: "bank" },
    { ...charge("bank", "2026-09-20", -50_000_00, "HDFC CARD PAYMENT"), transferGroupId: "pay", transferAccountId: "hdfc" },
    // Outside the window.
    charge("hdfc", "2026-07-12", -9_999_00, "FINANCE CHARGES"),
    charge("hdfc", "2026-10-19", -9_999_00, "FINANCE CHARGES"),
  ]).run();
}

async function report(app: ReturnType<typeof makeApp>["app"], query: string) {
  const res = await app.request(`/api/v1/reports/card-costs?${query}`);
  expect(res.status).toBe(200);
  return cardCostsResponse.parse(await res.json());
}

test("the cost of credit splits card charges by kind, month and card", async () => {
  const { app, db } = makeApp();
  seed(db);
  const body = await report(app, "startDate=2026-08-01&endDate=2026-10-18");

  expect(body.byKind).toEqual({
    interest: 26_096_00,
    late_fee: 1_000_00,
    forex: 6_786_00,
    annual_fee: 68_500_00,
    processing_fee: 0,
    gst: 17_438_80,
  });
  expect(body.totalCents).toBe(1_19_820_80);
  expect(body.months.map((m) => [m.month, m.totalCents])).toEqual([
    ["2026-08", 23_485_00], ["2026-09", 93_785_80], ["2026-10", 2_550_00],
  ]);
  expect(body.cards.map((c) => [c.accountId, c.totalCents])).toEqual([
    ["hdfc", 32_307_80], ["axis", 8_853_00], ["plat", 78_660_00],
  ]);
  expect(body.months.reduce((sum, m) => sum + m.totalCents, 0)).toBe(body.totalCents);
});

test("an empty month is listed with zero costs", async () => {
  const { app, db } = makeApp();
  seed(db);
  const body = await report(app, "startDate=2026-06-01&endDate=2026-06-30");
  expect(body.months).toEqual([{ month: "2026-06", byKind: body.byKind, totalCents: 0 }]);
  expect(body.cards).toEqual([]);
});

test("the window must be two valid dates in order", async () => {
  const { app } = makeApp();
  for (const query of ["startDate=2026-08-01", "startDate=2026-09-01&endDate=2026-08-01", "startDate=2026-02-30&endDate=2026-03-01"]) {
    const res = await app.request(`/api/v1/reports/card-costs?${query}`);
    expect(res.status).toBe(400);
  }
  expect((await app.request("/api/v1/reports/card-costs?startDate=2026-08-01&endDate=2026-08-31&card=x")).status).toBe(400);
});
