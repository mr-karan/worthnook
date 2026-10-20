import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { cardCyclesResponse } from "./reports_card_cycles.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values([
    { id: "bank", name: "HDFC Savings", kind: "checking" },
    { id: "plat", name: "Amex Platinum", kind: "credit_card", statementDay: 26, sortOrder: 1 },
    { id: "res", name: "Amex Reserve", kind: "credit_card", sortOrder: 2 },
    { id: "hdfc", name: "HDFC Card", kind: "credit_card", statementDay: 12, sortOrder: 3 },
  ]).run();
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, timezone: "UTC" } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

function patch(app: ReturnType<typeof makeApp>["app"], id: string, body: unknown) {
  return app.request(`/api/v1/accounts/${id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

async function frozen(app: ReturnType<typeof makeApp>["app"], asOf: string) {
  const res = await app.request(`/api/v1/reports/card-cycles?asOf=${asOf}`);
  expect(res.status).toBe(200);
  return cardCyclesResponse.parse(await res.json()).frozen;
}

const row = { origin: "statement", cleared: true } as const;

test("a frozen card reports the purchases booked on it since the freeze", async () => {
  const { app, db } = makeApp();
  const res = await patch(app, "plat", { frozenSince: "2026-10-20" });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ account: { id: "plat", frozenSince: "2026-10-20" } });
  expect((await patch(app, "res", { frozenSince: "2026-10-20" })).status).toBe(200);

  db.insert(schema.transactions).values([
    { ...row, id: "before", accountId: "plat", amountCents: -5_000_00, date: "2026-10-19", payeeName: "Taj" },
    { ...row, id: "new", accountId: "plat", amountCents: -1_499_00, date: "2026-10-21", payeeName: "Netflix" },
    { ...row, id: "new2", accountId: "plat", amountCents: -2_000_00, date: "2026-10-22", payeeName: "Uber" },
    { ...row, id: "refund", accountId: "plat", amountCents: 300_00, date: "2026-10-22", payeeName: "Uber" },
    { ...row, id: "emi", accountId: "plat", amountCents: -21_371_00, date: "2026-10-22", notes: "INSTALLMENT PRINCIPAL AMOUNT 3 OF 6" },
    { ...row, id: "fee", accountId: "plat", amountCents: -1_000_00, date: "2026-10-22", notes: "LATE PAYMENT FEE" },
    { ...row, id: "later", accountId: "plat", amountCents: -999_00, date: "2026-10-30", payeeName: "Later" },
    { ...row, id: "pay-bank", accountId: "bank", amountCents: -9_000_00, date: "2026-10-22", transferGroupId: "p", transferAccountId: "plat" },
    { ...row, id: "pay-card", accountId: "plat", amountCents: 9_000_00, date: "2026-10-22", transferGroupId: "p", transferAccountId: "bank" },
    { ...row, id: "hdfc-spend", accountId: "hdfc", amountCents: -700_00, date: "2026-10-22", payeeName: "Cafe" },
  ]).run();

  expect(await frozen(app, "2026-10-25")).toEqual([
    { accountId: "plat", name: "Amex Platinum", since: "2026-10-20",
      newCharges: { count: 2, cents: 3_499_00, latestDate: "2026-10-22" } },
    { accountId: "res", name: "Amex Reserve", since: "2026-10-20",
      newCharges: { count: 0, cents: 0, latestDate: null } },
  ]);

  expect((await patch(app, "res", { frozenSince: null })).status).toBe(200);
  expect((await frozen(app, "2026-10-25")).map((card) => card.accountId)).toEqual(["plat"]);
});

test("only a credit card can be frozen", async () => {
  const { app } = makeApp();
  const res = await patch(app, "bank", { frozenSince: "2026-10-20" });
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "frozen_not_card" });
  expect((await patch(app, "plat", { frozenSince: "2026-10-20" })).status).toBe(200);
  expect((await patch(app, "plat", { kind: "checking" })).status).toBe(400);
  expect((await patch(app, "plat", { frozenSince: "2026-02-30" })).status).toBe(400);
});
