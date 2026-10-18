import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

const base = {
  id: "recurrence-1",
  accountId: "account-1",
  amountCents: -5000,
  cadence: "monthly",
  nextDate: "2026-01-31",
};

test("recurrence routes default, persist, and patch the interval", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts)
    .values({ id: "account-1", name: "Main" })
    .run();

  const created = await app.request("/api/v1/recurrences", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(base),
  });
  expect(created.status).toBe(201);
  expect(await created.json()).toMatchObject({
    recurrence: { interval: 1 },
  });

  const patched = await app.request("/api/v1/recurrences/recurrence-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ interval: 2 }),
  });
  expect(patched.status).toBe(200);
  expect(await patched.json()).toMatchObject({
    recurrence: { interval: 2 },
  });

  const row = db.select().from(schema.recurrences).get();
  expect(row).toMatchObject({ interval: 2 });
  expect(db.select().from(schema.recurrences).all()).toHaveLength(1);
});

test.each([
  { interval: 0 },
  { interval: 1.5 },
  // Reminders were removed because nothing delivered them. A client that
  // still sends them must fail loudly instead of believing one was saved.
  { reminderEnabled: true },
  { reminderLeadDays: 1 },
])("recurrence routes reject invalid settings: %j", async (invalid) => {
  const { app, db } = makeApp();
  db.insert(schema.accounts)
    .values({ id: "account-1", name: "Main" })
    .run();
  const response = await app.request("/api/v1/recurrences", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...base, ...invalid }),
  });
  expect(response.status).toBe(400);
  expect(db.select().from(schema.recurrences).all()).toHaveLength(0);
});

test("recurrence PATCH refuses the removed reminder fields by name", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts).values({ id: "account-1", name: "Main" }).run();
  db.insert(schema.recurrences).values({ ...base, id: "r1" }).run();
  const response = await app.request("/api/v1/recurrences/r1", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: '{"reminderEnabled":true}',
  });
  expect(response.status).toBe(400);
  expect(JSON.stringify(await response.json())).toContain("reminderEnabled");
});

test("recurrences reject missing or archived references", async () => {
  const { app, db } = makeApp();
  const missing = await app.request("/api/v1/recurrences", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(base),
  });
  expect(missing.status).toBe(404);
  expect(db.select().from(schema.recurrences).all()).toHaveLength(0);
  db.insert(schema.accounts).values({ id: "account-1", name: "Archived", archived: true }).run();
  const archived = await app.request("/api/v1/recurrences", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(base),
  });
  expect(archived.status).toBe(404);
  expect(db.select().from(schema.recurrences).all()).toHaveLength(0);
});

test("recurrence PATCH rejects id and sparse POST keeps unsupplied fields", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts).values({ id: "account-1", name: "Main" }).run();
  db.insert(schema.recurrences).values({
    id: "r1", accountId: "account-1", amountCents: -500, nextDate: "2026-09-15",
    cadence: "monthly", interval: 3,
    notes: "Keep this", createdAt: 123, updatedAt: 123,
  }).run();
  const patch = await app.request("/api/v1/recurrences/r1", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: '{"id":"hijacked"}',
  });
  expect(patch.status).toBe(400);
  const replay = await app.request("/api/v1/recurrences", {
    method: "POST", headers: { "content-type": "application/json" },
    body: '{"id":"r1","amountCents":-600}',
  });
  expect(replay.status).toBe(201);
  expect(await replay.json()).toMatchObject({ recurrence: {
    id: "r1", amountCents: -600, notes: "Keep this", interval: 3, createdAt: 123,
  } });
  expect(db.select().from(schema.recurrences).where(eq(schema.recurrences.id, "hijacked")).get()).toBeUndefined();
});
