import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";
import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { recurringReport } from "./recurring.ts";

test("a monthly recurrence without an anchor recovers after February", () => {
  const db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.recurrences).values({ id: "rent", accountId: "bank",
    amountCents: -100, cadence: "monthly", nextDate: "2026-01-31", anchorDay: null }).run();
  expect(recurringReport(db, "2026-03-10", "UTC").upcoming.map(row => row.date)).toEqual(["2026-03-31"]);
  expect(recurringReport(db, "2026-04-20", "UTC").upcoming.map(row => row.date)).toEqual(["2026-04-30"]);
});
