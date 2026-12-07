import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { ProjectionValidationError } from "../db/integrity.ts";
import { createTransaction, deleteTransaction, patchTransaction } from "./mutations.ts";
import { createTransferPair } from "./transfers.ts";

let db: Db;

beforeEach(() => {
  db = migratedTestDb();
  db.insert(schema.accounts).values([
    { id: "bank", name: "HDFC Savings", kind: "savings" },
    { id: "cash", name: "Cash", kind: "cash" },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday" }).run();
  db.insert(schema.categories).values([
    { id: "food", groupId: "g", name: "Eating out" },
    { id: "groc", groupId: "g", name: "Groceries" },
  ]).run();
});

const row = (id: string) => db.select().from(schema.transactions).where(eq(schema.transactions.id, id)).get();

function expense(id: string, extra: Partial<schema.NewTransaction> = {}): schema.NewTransaction {
  return { id, accountId: "bank", amountCents: -450_00, date: "2026-09-05", payeeName: "Swiggy", ...extra };
}

test("a create that fails validation writes nothing", () => {
  expect(() => createTransaction(db, expense("t1", { categoryId: "missing" }))).toThrow(ProjectionValidationError);
  expect(db.select().from(schema.transactions).all()).toEqual([]);
  expect(db.select().from(schema.payeeCategories).all()).toEqual([]);
});

test("a transfer leg mirrors amount, date and notes onto its sibling", () => {
  const { primary, mirror } = createTransferPair(db, {
    id: "out", accountId: "bank", amountCents: -3000_00, date: "2026-09-02", transferAccountId: "cash", notes: "ATM",
  });
  patchTransaction(db, primary.id, { amountCents: -2500_00, date: "2026-09-03", notes: "ATM withdrawal" });
  expect(row(mirror.id!)).toMatchObject({ amountCents: 2500_00, date: "2026-09-03", notes: "ATM withdrawal" });
});

test("a transfer leg keeps its account and never takes a category", () => {
  const { primary } = createTransferPair(db, { id: "out", accountId: "bank", amountCents: -100, date: "2026-09-02", transferAccountId: "cash" });
  expect(() => patchTransaction(db, primary.id, { categoryId: "food" })).toThrow(/cannot change/);
  expect(() => patchTransaction(db, primary.id, { accountId: "cash" })).toThrow(/cannot change/);
  expect(row(primary.id)).toMatchObject({ accountId: "bank", categoryId: null });
});

test("deleting one transfer leg deletes both", () => {
  const { primary, mirror } = createTransferPair(db, { id: "out", accountId: "bank", amountCents: -100, date: "2026-09-02", transferAccountId: "cash" });
  expect(deleteTransaction(db, mirror.id!).map((r) => r.id).sort()).toEqual([primary.id, mirror.id].sort());
  expect(db.select().from(schema.transactions).all()).toEqual([]);
});

test("an empty payee is refused and a missing row is a 404", () => {
  createTransaction(db, expense("t1"));
  expect(() => patchTransaction(db, "t1", { payeeName: "  " })).toThrow(/cannot be empty/);
  expect(() => patchTransaction(db, "nope", { notes: "x" })).toThrow(/not found/);
  expect(() => deleteTransaction(db, "nope")).toThrow(/not found/);
});
