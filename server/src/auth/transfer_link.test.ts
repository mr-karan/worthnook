import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as tables from "../db/schema.ts";
import { insertUsers, issueKey, testWebAuth } from "./test_users.ts";
import { memoryDatabase } from "../db/test_database.ts";

// Stored rows become a transfer only via card-payment conversion; a PATCH carrying transfer fields must be refused by the integrity check.
test("PATCH cannot link two stored rows as a transfer", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(tables.accounts).values([
    { id: "bank", name: "Checking" },
    { id: "card", name: "Card", kind: "credit_card" },
  ]).run();
  db.insert(tables.transactions).values([
    { id: "out", accountId: "bank", date: "2026-09-15", amountCents: -5000, payeeName: "Card bill", origin: "manual" },
    { id: "in", accountId: "card", date: "2026-09-15", amountCents: 5000, payeeName: "Payment", origin: "manual" },
  ]).run();
  const config = {
    version: "test", revision: "test", timezone: "UTC", defaultCurrency: "INR", currencyMinorDigits: 2,
    requireAuth: true,
    ai: { enabled: false }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 },
  } as AppConfig;
  insertUsers(db);
  const web = testWebAuth(db);
  const app = createApp({ db, config, web });
  const agent = await issueKey(web, "p1", ["read", "write"]);
  const before = db.select().from(tables.transactions).all();

  for (const [id, body] of [
    ["out", { transferAccountId: "card" }],
    ["out", { transferAccountId: "card", transferGroupId: "g" }],
    ["out", { transferGroupId: "g" }],
    ["in", { transferAccountId: "bank", transferGroupId: "g" }],
  ] as const) {
    const res = await app.request(`/api/v1/transactions/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-api-key": agent },
      body: JSON.stringify(body),
    });
    expect(res.status, JSON.stringify(body)).toBe(422);
    expect(await res.json()).toMatchObject({ code: "projection_invalid" });
  }
  expect(db.select().from(tables.transactions).all()).toEqual(before);
  sqlite.close();
});
