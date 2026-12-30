import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { ensureLedgerSettings, readSettings } from "./settings.ts";

test("first boot stores the currency and timezone, and later server values change nothing", () => {
  const db = migratedTestDb({ seedSettings: false });
  ensureLedgerSettings(db, { defaultCurrency: "INR", timezone: "Asia/Kolkata" });
  expect(db.select().from(schema.settings).all()).toHaveLength(1);
  expect(readSettings(db)).toEqual({ currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "Asia/Kolkata" });
  ensureLedgerSettings(db, { defaultCurrency: "JPY", timezone: "UTC" });
  expect(readSettings(db)).toMatchObject({ currencyCode: "INR", timezone: "Asia/Kolkata" });
});

test("a new ledger refuses a currency that does not exist, and one that already runs is left alone", () => {
  const db = migratedTestDb({ seedSettings: false });
  expect(() => ensureLedgerSettings(db, { defaultCurrency: "ZZZ", timezone: "UTC" })).toThrow('WORTHNOOK_DEFAULT_CURRENCY must be a currency code such as INR, got "ZZZ"');
  ensureLedgerSettings(db, { defaultCurrency: "INR", timezone: "UTC" });
  ensureLedgerSettings(db, { defaultCurrency: "ZZZ", timezone: "UTC" });
  expect(readSettings(db).currencyCode).toBe("INR");
});
