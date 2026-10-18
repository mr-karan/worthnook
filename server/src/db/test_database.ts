import { Database } from "bun:sqlite";

import { SETTINGS_ID } from "../ledger/currency.ts";
import type { DbOrTx } from "../repos/command.ts";
import { disableLegacyAlterTable } from "./index.ts";
import { currencies, settings } from "./schema.ts";

export function memoryDatabase(): Database {
  const sqlite = new Database(":memory:");
  sqlite.run("PRAGMA foreign_keys = ON");
  disableLegacyAlterTable(sqlite);
  return sqlite;
}

export function seedPlanCurrency(db: DbOrTx, currencyCode: string, minorDigits: number): void {
  db.insert(settings).values({ id: SETTINGS_ID, currencyCode }).run();
  db.insert(currencies).values({ code: currencyCode, minorDigits }).run();
}
