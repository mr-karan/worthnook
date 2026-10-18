import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { recordCommand } from "../repos/command.ts";
import { updateTransactionRow } from "./source_identity.ts";

function fixture() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values([{ id: "a", name: "A" }, { id: "b", name: "B" }]).run();
  db.insert(schema.transactions).values([
    { id: "moving", accountId: "a", originRef: "before-ref", date: "2026-10-06", amountCents: -100, notes: "moving" },
    { id: "holder", accountId: "b", originRef: "final-ref", date: "2026-10-06", amountCents: -200, notes: "holder" },
  ]).run();
  const moving = db.select().from(schema.transactions).where(eq(schema.transactions.id, "moving")).get();
  if (!moving) throw new Error("Missing fixture transaction");
  return { sqlite, db, moving };
}

test("the final account and reference identify the holder and roll back earlier command writes", () => {
  const { sqlite, db, moving } = fixture();
  try {
    const before = db.select().from(schema.transactions).all();
    expect(() => recordCommand(db, (tx) => {
      tx.update(schema.transactions).set({ notes: "must roll back" }).where(eq(schema.transactions.id, "holder")).run();
      updateTransactionRow(tx, { ...moving, accountId: "b", originRef: "final-ref" });
    })).toThrow(expect.objectContaining({ status: 409, code: "source_identity_conflict", transactionId: "holder", accountId: "b", originRef: "final-ref" }));
    expect(db.select().from(schema.transactions).all()).toEqual(before);
    recordCommand(db, (tx) => updateTransactionRow(tx, { ...moving, accountId: "b", originRef: "unused-ref" }));
    expect(db.select().from(schema.transactions).where(eq(schema.transactions.id, "moving")).get()).toMatchObject({ accountId: "b", originRef: "unused-ref" });
  } finally { sqlite.close(); }
});

test("an unrelated unique constraint stays a database fault even when the row holds its own identity", () => {
  const { sqlite, db, moving } = fixture();
  try {
    sqlite.run("CREATE UNIQUE INDEX test_unique_notes ON transactions(notes)");
    expect(() => recordCommand(db, (tx) => updateTransactionRow(tx, { ...moving, notes: "holder" })))
      .toThrow("UNIQUE constraint failed: transactions.notes");
    expect(db.select().from(schema.transactions).where(eq(schema.transactions.id, "moving")).get()).toMatchObject({ accountId: "a", originRef: "before-ref", notes: "moving" });
    recordCommand(db, (tx) => updateTransactionRow(tx, { ...moving, notes: "a valid correction" }));
    expect(db.select().from(schema.transactions).where(eq(schema.transactions.id, "moving")).get()).toMatchObject({ notes: "a valid correction" });
  } finally { sqlite.close(); }
});
