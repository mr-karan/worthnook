import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import * as schema from "./schema.ts";
import { memoryDatabase } from "./test_database.ts";

function makeDb() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

function txn(
  overrides: { id: string } & Partial<typeof schema.transactions.$inferInsert>,
): typeof schema.transactions.$inferInsert {
  const now = Date.now();
  return {
    accountId: "a1",
    amountCents: -1000,
    date: "2026-06-01",
    origin: "manual",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

// `idx_tx_origin_ref` claims a source id once per account; a duplicate insert fails with SQLITE_CONSTRAINT.
test("a second row claiming one source identity on one account is rejected", () => {
  const db = makeDb();
  db.insert(schema.transactions)
    .values(txn({ id: "t1", origin: "sms", originRef: "sms:ref:ABC" }))
    .run();

  let error: unknown;
  try {
    db.insert(schema.transactions)
      .values(txn({ id: "t2", origin: "sms", originRef: "sms:ref:ABC" }))
      .run();
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(Error);
  expect((error as { code?: string }).code).toMatch(/^SQLITE_CONSTRAINT/);
  expect(db.select().from(schema.transactions).all()).toHaveLength(1);
});

// Scope is the account, not the origin: a statement line must not book a second row when an SMS row on that account carries its content id.
test("one account cannot hold one source identity twice under two origins", () => {
  const db = makeDb();
  db.insert(schema.transactions)
    .values(txn({ id: "s1", origin: "sms", originRef: "statement:v1:abc" }))
    .run();

  let error: unknown;
  try {
    db.insert(schema.transactions)
      .values(txn({ id: "s2", origin: "statement", originRef: "statement:v1:abc" }))
      .run();
  } catch (e) {
    error = e;
  }
  expect((error as { code?: string }).code).toMatch(/^SQLITE_CONSTRAINT/);
  expect(db.select().from(schema.transactions).all()).toHaveLength(1);
});

test("multiple rows with no source identity on one account are allowed (partial index)", () => {
  const db = makeDb();
  db.insert(schema.transactions)
    .values([
      txn({ id: "m1", originRef: null }),
      txn({ id: "m2", originRef: null }),
      txn({ id: "m3" }),
    ])
    .run();
  expect(db.select().from(schema.transactions).all()).toHaveLength(3);
});

// A bank reference names both legs of a transfer: the constraint is account-scoped so the second leg stays writable.
test("the same source identity on different accounts is allowed", () => {
  const db = makeDb();
  db.insert(schema.transactions)
    .values([
      txn({ id: "x1", accountId: "a1", origin: "sms", originRef: "sms:ref:XYZ" }),
      txn({ id: "x2", accountId: "a2", origin: "sms", originRef: "sms:ref:XYZ" }),
    ])
    .run();
  expect(db.select().from(schema.transactions).all()).toHaveLength(2);
});
