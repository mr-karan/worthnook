import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import { insertUsers, issueKey, testWebAuth } from "../auth/test_users.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

function database() {
  const db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

function makeApp(config: Partial<AppConfig> = {}) {
  const db = database();
  const full = {
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
    defaultCurrency: "INR",
    currencyMinorDigits: 2,
    timezone: "Asia/Kolkata",
    ...config,
  } as unknown as AppConfig;
  return { app: createApp({ db, config: full }), db };
}

test("GET /api/v1/users returns every user, oldest first, with currency metadata and AI availability", async () => {
  const { app, db } = makeApp({
    defaultCurrency: "USD",
    currencyMinorDigits: 2,
    timezone: "America/New_York",
    ai: { enabled: true } as AppConfig["ai"],
  });
  insertUsers(db, [
    { id: "p1", name: "Alex", username: "alex" },
    { id: "p2", name: "Sam", username: "sam" },
    { id: "u3", name: "Robin", username: "robin" },
  ]);
  const res = await app.request("/api/v1/users");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    users: [
      { id: "p1", name: "Alex", username: "alex" },
      { id: "p2", name: "Sam", username: "sam" },
      { id: "u3", name: "Robin", username: "robin" },
    ],
    currencyCode: "USD", minorDigits: 2, currencies: [{ code: "USD", minorDigits: 2 }],
    timezone: "America/New_York", aiEnabled: true, voiceEnabled: false,
  });
});

test("GET /api/v1/users/me names the key's owner, and a keyless request to an open server is not logged in", async () => {
  const db = database();
  insertUsers(db, [{ id: "p1", name: "Alex", username: "alex" }, { id: "p2", name: "Sam", username: "sam" }]);
  const web = testWebAuth(db);
  const config = {
    ai: { enabled: false }, rateLimit: { aiPerMinute: 0 }, defaultCurrency: "INR", currencyMinorDigits: 2,
    timezone: "Asia/Kolkata", requireAuth: false,
  } as unknown as AppConfig;
  const app = createApp({ db, config, web });
  const phone = await issueKey(web, "p2", ["read", "write"]);
  const me = await app.request("/api/v1/users/me", { headers: { "x-api-key": phone } });
  expect(me.status).toBe(200);
  expect(await me.json()).toEqual({ user: { id: "p2", name: "Sam", username: "sam" } });
  const keyless = await app.request("/api/v1/users/me");
  expect(keyless.status).toBe(401);
  expect(await keyless.json()).toMatchObject({ code: "unauthorized" });
});
