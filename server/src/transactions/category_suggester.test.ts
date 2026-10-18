import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { beforeEach, describe, expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import type { Db } from "../db/index.ts";
import { historicalCategoryForPayee, resolveCategory, suggestCategory } from "./category_suggester.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db as unknown as Db;
}

let seq = 0;
function addCategory(db: Db, id: string, name: string) {
  db.insert(schema.categories)
    .values({ id, name, groupId: "grp-1", sortOrder: 0 })
    .run();
}
function addTxn(
  db: Db,
  o: {
    payeeName?: string | null;
    categoryId?: string | null;
    transferGroupId?: string | null;
    origin?: schema.TransactionOrigin;
  },
) {
  const at = Date.now() + seq;
  db.insert(schema.transactions)
    .values({
      id: `tx-${seq++}`,
      accountId: "acct-1",
      categoryId: o.categoryId ?? null,
      payeeName: o.payeeName ?? null,
      amountCents: -100,
      date: `2026-07-${String((seq % 27) + 1).padStart(2, "0")}`,
      origin: o.origin ?? "manual",
      transferGroupId: o.transferGroupId ?? null,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

let db: Db;
beforeEach(() => {
  seq = 0;
  db = makeDb();
  db.insert(schema.categoryGroups)
    .values({ id: "grp-1", name: "Everyday", sortOrder: 0 })
    .run();
  addCategory(db, "groceries", "Groceries");
  addCategory(db, "eatingout", "Eating Out");
});

describe("historicalCategoryForPayee", () => {
  test("returns the category a payee clearly favours", () => {
    addTxn(db, { payeeName: "Blinkit", categoryId: "groceries" });
    addTxn(db, { payeeName: "Blinkit", categoryId: "groceries" });
    addTxn(db, { payeeName: "blinkit", categoryId: "groceries" });
    expect(historicalCategoryForPayee(db, "Blinkit")).toBe("groceries");
  });

  test("abstains when the payee is split across categories", () => {
    addTxn(db, { payeeName: "Amazon", categoryId: "groceries" });
    addTxn(db, { payeeName: "Amazon", categoryId: "eatingout" });
    expect(historicalCategoryForPayee(db, "Amazon")).toBeNull();
  });

  test("ignores transfers and reconcile rows", () => {
    addTxn(db, { payeeName: "Cred", categoryId: "groceries", transferGroupId: "g1" });
    addTxn(db, { payeeName: "Cred", categoryId: "groceries", origin: "reconcile" });
    expect(historicalCategoryForPayee(db, "Cred")).toBeNull();
  });

  test("never points at a deleted category", () => {
    addTxn(db, { payeeName: "Ghost", categoryId: "removed-cat" });
    addTxn(db, { payeeName: "Ghost", categoryId: "removed-cat" });
    expect(historicalCategoryForPayee(db, "Ghost")).toBeNull();
  });

  test("no payee, no guess", () => {
    expect(historicalCategoryForPayee(db, null)).toBeNull();
    expect(historicalCategoryForPayee(db, "  ")).toBeNull();
  });
});

describe("suggestCategory", () => {
  test("a refund or cashback payee is not suggested as Income", () => {
    addCategory(db, "income", "Income");
    expect(suggestCategory(db, { payeeName: "Quux refund" })).toBeNull();
    expect(suggestCategory(db, { payeeName: "Quux cashback" })).toBeNull();
    expect(suggestCategory(db, { payeeName: "Salary" })).toEqual({ categoryId: "income", source: "dictionary" });
  });

  test("suggests from history when no rule or dictionary entry applies", () => {
    addTxn(db, { payeeName: "Unknown Store", categoryId: "groceries" });
    addTxn(db, { payeeName: "Unknown Store", categoryId: "groceries" });
    expect(suggestCategory(db, { payeeName: "Unknown Store" })).toEqual({
      categoryId: "groceries",
      source: "history",
    });
  });

  test("a matching rule wins over history and is reported as a rule", () => {
    db.insert(schema.rules)
      .values({
        id: "rule-1",
        name: "Swiggy → Eating Out",
        enabled: true,
        triggerType: "user",
        stage: "main",
        priority: 100,
        triggerPayload: JSON.stringify({
          match: "all",
          conditions: [{ field: "payee", op: "is", value: "swiggy" }],
        }),
        actionPayload: JSON.stringify({ actions: [{ type: "set_category", value: "eatingout" }] }),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      .run();
    // History would say groceries, but the rule says eating out.
    addTxn(db, { payeeName: "Swiggy", categoryId: "groceries" });
    addTxn(db, { payeeName: "Swiggy", categoryId: "groceries" });
    expect(suggestCategory(db, { payeeName: "Swiggy" })).toEqual({
      categoryId: "eatingout",
      source: "rule",
    });
  });

  test("nothing to go on returns null", () => {
    expect(suggestCategory(db, { payeeName: "Unheard Of" })).toBeNull();
  });
});

test("category resolution puts rules, hints, dictionary and history in order", () => {
  addTxn(db, { payeeName: "Blinkit", categoryId: "eatingout" });
  expect(resolveCategory(db, { ruledCategoryId: "groceries", hintId: "eatingout", payeeName: "Blinkit" }))
    .toEqual({ categoryId: "groceries", source: "rule" });
  expect(resolveCategory(db, { hintId: "eatingout", payeeName: "Blinkit" }))
    .toEqual({ categoryId: "eatingout", source: "hint" });
  expect(resolveCategory(db, { payeeName: "Blinkit" }))
    .toEqual({ categoryId: "groceries", source: "dictionary" });
  addTxn(db, { payeeName: "Unknown Store", categoryId: "eatingout" });
  expect(resolveCategory(db, { payeeName: "Unknown Store" }))
    .toEqual({ categoryId: "eatingout", source: "history" });
  expect(resolveCategory(db, { hintId: "missing", hint: "missing", payeeName: "No History" }))
    .toEqual({ categoryId: null, source: "none" });
});

test("ambiguous category hints do not pick the first matching name", () => {
  addCategory(db, "duplicate-groceries", "Groceries");
  expect(resolveCategory(db, { hint: "Groceries", payeeName: "No History" }))
    .toEqual({ categoryId: null, source: "none" });
});

test("the category preview uses the merchant dictionary like a create", () => {
  expect(suggestCategory(db, { payeeName: "Blinkit" })).toEqual({ categoryId: "groceries", source: "dictionary" });
});
