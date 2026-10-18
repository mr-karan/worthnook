import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { ensureLedgerCurrency } from "./currency.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeDb() {
  const db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

test("first boot persists the money contract and later currency drift refuses startup", () => {
  const db = makeDb();
  ensureLedgerCurrency(db, { defaultCurrency: "INR", currencyMinorDigits: 2 });
  expect(db.select().from(schema.settings).all()).toHaveLength(1);
  expect(db.select().from(schema.currencies).all()).toEqual([expect.objectContaining({ code: "INR", minorDigits: 2 })]);
  expect(() => ensureLedgerCurrency(db, { defaultCurrency: "JPY", currencyMinorDigits: 0 }))
    .toThrow(/locked to INR/);
});
