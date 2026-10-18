import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { eq } from "drizzle-orm";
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

test("category groups cannot be deleted while referenced and category writes require a real group", async () => {
  const { app, db } = makeApp();
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Everyday" }).run();
  db.insert(schema.categories).values({ id: "c1", name: "Food", groupId: "g1" }).run();
  const before = db.select().from(schema.categories).all().length;

  const groupDelete = await app.request("/api/v1/category-groups/g1", { method: "DELETE" });
  expect(groupDelete.status).toBe(409);
  expect(db.select().from(schema.categoryGroups).where(eq(schema.categoryGroups.id, "g1")).get()).toBeTruthy();
  expect(db.select().from(schema.categories).all()).toHaveLength(before);

  const create = await app.request("/api/v1/categories", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Orphan", groupId: "missing" }),
  });
  expect(create.status).toBe(400);
  const patch = await app.request("/api/v1/categories/c1", {
    method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ groupId: "missing" }),
  });
  expect(patch.status).toBe(400);
  expect(db.select().from(schema.categories).where(eq(schema.categories.id, "c1")).get()?.groupId).toBe("g1");
});

test("DELETE category nulls txn/recurrence category, promotes children, drops budgets", async () => {
  const { app, db } = makeApp();
  const now = Date.now();
  db.insert(schema.categoryGroups)
    .values({ id: "g1", name: "Everyday", sortOrder: 0 })
    .run();
  db.insert(schema.categories)
    .values([
      { id: "c1", name: "Food", groupId: "g1" },
      { id: "c2", name: "Dining", groupId: "g1" },
      { id: "c3", name: "Travel", groupId: "g1" },
    ])
    .run();
  db.insert(schema.accounts)
    .values({ id: "a1", name: "HDFC", createdAt: now })
    .run();
  db.insert(schema.transactions)
    .values([
      {
        id: "t1",
        accountId: "a1",
        categoryId: "c1",
        amountCents: -1000,
        date: "2026-06-01",
        origin: "manual",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "t2",
        accountId: "a1",
        categoryId: "c3",
        amountCents: -700,
        date: "2026-06-02",
        origin: "manual",
        createdAt: now,
        updatedAt: now,
      },
    ])
    .run();
  db.insert(schema.recurrences)
    .values({
      id: "r1",
      accountId: "a1",
      categoryId: "c1",
      amountCents: -2000,
      cadence: "monthly",
      nextDate: "2026-07-01",
      createdAt: now,
      updatedAt: now,
    })
    .run();
  db.insert(schema.budgets)
    .values({
      categoryId: "c1",
      month: "2026-06",
      assignedCents: 50000,
    })
    .run();

  const res = await app.request("/api/v1/categories/c1", { method: "DELETE" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ deleted: true, id: "c1" });

  expect(
    db
      .select()
      .from(schema.categories)
      .where(eq(schema.categories.id, "c1"))
      .get(),
  ).toBeUndefined();
  expect(
    db
      .select()
      .from(schema.transactions)
      .where(eq(schema.transactions.id, "t1"))
      .get()?.categoryId,
  ).toBeNull();
  expect(
    db
      .select()
      .from(schema.transactions)
      .where(eq(schema.transactions.id, "t2"))
      .get()?.categoryId,
  ).toBe("c3");
  expect(
    db
      .select()
      .from(schema.recurrences)
      .where(eq(schema.recurrences.id, "r1"))
      .get()?.categoryId,
  ).toBeNull();
  expect(db.select().from(schema.budgets).all()).toHaveLength(0);
});

test("DELETE a missing category is a clean 404, writes nothing", async () => {
  const { app, db } = makeApp();
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Expenses" }).run();
  db.insert(schema.categories).values({ id: "keep", name: "Keep", groupId: "g1" }).run();
  const res = await app.request("/api/v1/categories/nope", { method: "DELETE" });
  expect(res.status).toBe(404);
  expect(db.select().from(schema.categories).all().map((row) => row.id)).toEqual(["keep"]);
});

test("sparse category rename and POST replay preserve hidden and sort order", async () => {
  const { app, db } = makeApp();
  db.insert(schema.categoryGroups).values({ id: "g1", name: "Expenses", isIncome: false, sortOrder: 7 }).run();
  db.insert(schema.categories).values({ id: "c1", name: "Dining", groupId: "g1", hidden: true, sortOrder: 9 }).run();
  const request = (method: "PATCH" | "POST", path: string, body: object) => app.request(path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const patch = await request("PATCH", "/api/v1/categories/c1", { name: "Restaurants" });
  expect(patch.status).toBe(200);
  expect(await patch.json()).toMatchObject({ category: { name: "Restaurants", hidden: true, sortOrder: 9 } });
  const replay = await request("POST", "/api/v1/categories", { id: "c1", name: "Dining out" });
  expect(replay.status).toBe(201);
  expect(await replay.json()).toMatchObject({ category: { name: "Dining out", hidden: true, sortOrder: 9, groupId: "g1" } });
  const group = await request("POST", "/api/v1/category-groups", { id: "g1", name: "Bills" });
  expect(group.status).toBe(201);
  expect(await group.json()).toMatchObject({ group: { name: "Bills", isIncome: false, sortOrder: 7 } });
  const rejected = await request("PATCH", "/api/v1/categories/c1", { id: "hijacked" });
  expect(rejected.status).toBe(400);
  expect(db.select().from(schema.categories).where(eq(schema.categories.id, "c1")).get()).toBeDefined();
});
