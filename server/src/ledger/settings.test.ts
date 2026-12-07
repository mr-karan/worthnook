import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { ensureLedgerSettings, readSettings } from "./settings.ts";

test("first boot stores the currency and timezone, and a later currency change refuses startup", () => {
  const db = migratedTestDb({ seedSettings: false });
  ensureLedgerSettings(db, { defaultCurrency: "INR", timezone: "Asia/Kolkata" });
  expect(db.select().from(schema.settings).all()).toHaveLength(1);
  expect(readSettings(db)).toEqual({ currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "Asia/Kolkata" });
  expect(() => ensureLedgerSettings(db, { defaultCurrency: "JPY", timezone: "UTC" })).toThrow(/locked to INR/);
  ensureLedgerSettings(db, { defaultCurrency: "INR", timezone: "UTC" });
  expect(readSettings(db).timezone).toBe("Asia/Kolkata");
});
