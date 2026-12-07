import { beforeEach, expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { createTransaction, patchTransaction } from "./mutations.ts";
import { normalizePayeeKey } from "./payee_memory.ts";
import { createTransferPair } from "./transfers.ts";

let db: Db;

beforeEach(() => {
  db = migratedTestDb();
  db.insert(schema.accounts).values([{ id: "bank", name: "HDFC Savings" }, { id: "cash", name: "Cash", kind: "cash" }]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday" }).run();
  db.insert(schema.categories).values([
    { id: "food", groupId: "g", name: "Eating out" },
    { id: "groc", groupId: "g", name: "Groceries" },
  ]).run();
});

const memory = () => db.select().from(schema.payeeCategories).all().map((r) => [r.normalizedPayee, r.categoryId]);

test("normalizing lowercases, trims and collapses spaces", () => {
  expect(normalizePayeeKey("  Swiggy   Instamart ")).toBe("swiggy instamart");
  expect(normalizePayeeKey("   ")).toBeNull();
  expect(normalizePayeeKey(null)).toBeNull();
});

test("a categorised expense teaches its payee's category", () => {
  createTransaction(db, { id: "t1", accountId: "bank", amountCents: -300, date: "2026-09-01", payeeName: " Swiggy  Instamart", categoryId: "groc" });
  expect(memory()).toEqual([["swiggy instamart", "groc"]]);
});

test("the last category saved for a payee wins, including a later edit", () => {
  createTransaction(db, { id: "t1", accountId: "bank", amountCents: -300, date: "2026-09-01", payeeName: "Swiggy", categoryId: "groc" });
  createTransaction(db, { id: "t2", accountId: "bank", amountCents: -400, date: "2026-09-02", payeeName: "swiggy", categoryId: "food" });
  expect(memory()).toEqual([["swiggy", "food"]]);
  patchTransaction(db, "t2", { categoryId: "groc" });
  expect(memory()).toEqual([["swiggy", "groc"]]);
});

test("an uncategorised row, an amount-only edit and a transfer teach nothing", () => {
  createTransaction(db, { id: "t1", accountId: "bank", amountCents: -300, date: "2026-09-01", payeeName: "Zomato" });
  patchTransaction(db, "t1", { amountCents: -350 });
  createTransferPair(db, { id: "x", accountId: "bank", amountCents: -100, date: "2026-09-01", payeeName: "Me", transferAccountId: "cash" });
  expect(memory()).toEqual([]);
});

test("naming a payee on a categorised row teaches the pair", () => {
  createTransaction(db, { id: "t1", accountId: "bank", amountCents: -300, date: "2026-09-01", categoryId: "food" });
  expect(memory()).toEqual([]);
  patchTransaction(db, "t1", { payeeName: "Third Wave Coffee" });
  expect(memory()).toEqual([["third wave coffee", "food"]]);
});
