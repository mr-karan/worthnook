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

function charged(categoryId: string | null = null) {
  const db = migratedTestDb();
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  const bill = (id: string, amountCents: number) => db.insert(schema.recurrences).values({ id, name: id, accountId: "bank",
    amountCents, categoryId, cadence: "monthly", nextDueDate: "2026-04-05" }).run();
  const charges = (payeeName: string, amountCents: number, recurrenceId: string | null = null) => {
    for (const month of ["01", "02", "03"]) db.insert(schema.transactions).values({ id: payeeName + month, accountId: "bank", payeeName,
      amountCents, date: `2026-${month}-05`, recurrenceId: month === "01" ? recurrenceId : null }).run();
  };
  return { db, bill, charges, read: () => recurringReport(db, "2026-03-20", "UTC") };
}

test("a bill with no payee counts in the monthly average, with what was paid for it", () => {
  const { bill, charges, read } = charged();
  bill("Rent", -100);
  charges("Rent", -100);
  expect(read().monthly.at(-1)).toEqual({ month: "2026-03", actualCents: 100, committedCents: 100 });
  expect(read().flags).toEqual([]);
});

test("a bill already paid under another payee is not suggested again", () => {
  const { bill, charges, read } = charged();
  bill("Rent", -500);
  charges("Maple Court Apartments", -100);
  expect(read().suggestions).toMatchObject([{ payeeName: "Maple Court Apartments" }]);
  bill("Home", -100);
  expect(read().suggestions).toEqual([]);
});

test("a linked payment tracks its payee; a second subscription at the same price is still suggested", () => {
  const { bill, charges, read } = charged();
  bill("Rent", -500);
  charges("Maple Court Apartments", -100, "Rent");
  expect(read().suggestions).toEqual([]);
  bill("Netflix", -200);
  charges("Netflix", -200);
  charges("Spotify", -200);
  expect(read().suggestions).toMatchObject([{ payeeName: "Spotify" }]);
});

test("a one-off comes up once, adds nothing to the monthly average and is never flagged", () => {
  const db = migratedTestDb();
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.recurrences).values([
    { id: "deposit", name: "Deposit", payeeName: "Venue", accountId: "bank", amountCents: -900, cadence: "once", nextDueDate: "2026-03-05", createdAt: 0 },
    { id: "wages", name: "Cleaner", accountId: "bank", amountCents: -600, cadence: "biweekly", nextDueDate: "2026-03-06" },
    { id: "fees", name: "School", accountId: "bank", amountCents: -1200, cadence: "semiannual", nextDueDate: "2026-06-01" },
    { id: "emi", name: "EMI", accountId: "bank", amountCents: -50, cadence: "weekly", nextDueDate: "2026-03-07", endDate: "2026-03-14" },
  ]).run();
  db.insert(schema.transactions).values({ id: "old", accountId: "bank", payeeName: "Venue", amountCents: -100, date: "2025-12-01" }).run();
  const report = recurringReport(db, "2026-03-01", "UTC");
  expect(report.upcoming.map(row => `${row.recurrenceId}:${row.date}`))
    .toEqual(["deposit:2026-03-05", "wages:2026-03-06", "emi:2026-03-07", "emi:2026-03-14", "wages:2026-03-20"]);
  // 600 × 26 / 12, 1200 / 6 and 50 × 52 / 12.
  expect(report.monthly.at(-1)!.committedCents).toBe(Math.round(1300 + 200 + 50 * 52 / 12));
  expect(report.flags).toEqual([]);
});
