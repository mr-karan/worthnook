import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { recurringReport } from "./recurring.ts";

test("a monthly bill on the 31st clamps to short months and recovers", () => {
  const db = migratedTestDb();
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.recurrences).values({ id: "rent", name: "Rent", accountId: "bank",
    amountCents: -100, cadence: "monthly", nextDueDate: "2026-01-31", anchorDay: null }).run();
  expect(recurringReport(db, "2026-02-10", "UTC").upcoming.map(row => row.date)).toEqual(["2026-02-28"]);
  expect(recurringReport(db, "2026-03-10", "UTC").upcoming.map(row => row.date)).toEqual(["2026-03-31"]);
  expect(recurringReport(db, "2026-04-20", "UTC").upcoming.map(row => row.date)).toEqual(["2026-04-30"]);
});

test("a paused bill is left out of the report", () => {
  const db = migratedTestDb();
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.recurrences).values({ id: "gym", name: "Gym", accountId: "bank",
    amountCents: -100, cadence: "monthly", nextDueDate: "2026-03-05", active: false }).run();
  expect(recurringReport(db, "2026-03-01", "UTC").upcoming).toEqual([]);
});
