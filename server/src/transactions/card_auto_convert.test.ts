import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as tables from "../db/schema.ts";
import { insertUsers, issueKey, testWebAuth } from "../auth/test_users.ts";
import { memoryDatabase } from "../db/test_database.ts";

const WORDING = "UPI-CRED-CRED.CLUB@AXISB-UTIB0000114-PAYMENT ON CRED";

function setup(storedCardCredit: boolean) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(tables.accounts).values([
    { id: "bank", name: "Checking" },
    { id: "card", name: "Card", kind: "credit_card" },
  ]).run();
  if (storedCardCredit) {
    db.insert(tables.transactions).values({
      id: "stored", accountId: "card", date: "2026-09-15", amountCents: 5000, payeeName: "Payment received",
      origin: "statement", cleared: true, reconciled: true,
    }).run();
  }
  const config = {
    version: "test", revision: "test", timezone: "UTC", defaultCurrency: "INR", currencyMinorDigits: 2,
    requireAuth: true,
    ai: { enabled: false }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 },
  } as AppConfig;
  insertUsers(db);
  const web = testWebAuth(db);
  const app = createApp({ db, config, web });
  const writeKey = () => issueKey(web, "p1", ["read", "write"]);
  const post = (key: string, path: string, body: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key },
      body: JSON.stringify(body),
    });
  const create = (key: string) => post(key, "/api/v1/transactions", {
    id: "new", accountId: "bank", date: "2026-09-15", amountCents: -5000, payeeName: WORDING,
  });
  const importLine = (key: string) => post(key, "/api/v1/import/confirm", {
    accountId: "bank",
    lines: [{ lineId: "pay", importedId: "bank:pay", date: "2026-09-15", amountCents: -5000, payee: WORDING, notes: null }],
    selectedMissingLineIds: ["pay"],
  });
  const rows = () => db.select().from(tables.transactions).all();
  return { sqlite, writeKey, post, create, importLine, rows };
}

for (const [label, write] of [["POST /transactions", "create"], ["/import/confirm", "importLine"]] as const) {
  test(`${label}: a write key links the stored counterpart`, async () => {
    const ctx = setup(true);
    const res = await ctx[write](await ctx.writeKey());
    expect(res.status).toBe(write === "create" ? 201 : 200);
    const after = ctx.rows();
    expect(after).toHaveLength(2);
    const stored = after.find((r) => r.id === "stored");
    const created = after.find((r) => r.id !== "stored");
    expect(created?.transferGroupId).not.toBeNull();
    expect(stored?.transferGroupId).toBe(created?.transferGroupId);
    ctx.sqlite.close();
  });

  test(`${label}: a write key gets a synthetic card leg when nothing is stored`, async () => {
    const ctx = setup(false);
    const res = await ctx[write](await ctx.writeKey());
    expect(res.status).toBe(write === "create" ? 201 : 200);
    const after = ctx.rows();
    expect(after).toHaveLength(2);
    const bank = after.find((r) => r.accountId === "bank");
    const leg = after.find((r) => r.accountId === "card");
    expect(bank?.transferGroupId).not.toBeNull();
    expect(leg?.transferGroupId).toBe(bank?.transferGroupId);
    expect(leg).toMatchObject({ origin: "transfer", cleared: false, amountCents: 5000 });
    ctx.sqlite.close();
  });
}

test("POST /transactions: an omitted cleared saves cleared, an explicit false stays uncleared, and the synthetic card leg stays uncleared", async () => {
  const ctx = setup(false);
  const key = await ctx.writeKey();
  expect((await ctx.create(key)).status).toBe(201);
  const plain = await ctx.post(key, "/api/v1/transactions", {
    id: "pending", accountId: "bank", date: "2026-09-16", amountCents: -700, payeeName: "Corner shop", cleared: false,
  });
  expect(plain.status).toBe(201);
  const rows = ctx.rows();
  expect(rows.find((r) => r.id === "new")).toMatchObject({ cleared: true });
  expect(rows.find((r) => r.id === "pending")).toMatchObject({ cleared: false });
  expect(rows.find((r) => r.accountId === "card")).toMatchObject({ origin: "transfer", cleared: false });
  ctx.sqlite.close();
});
