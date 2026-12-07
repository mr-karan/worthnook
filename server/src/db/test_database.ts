import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

import { SETTINGS_ID } from "../ledger/settings.ts";
import type { DbOrTx } from "../repos/command.ts";
import { type Db, disableLegacyAlterTable } from "./index.ts";
import * as schema from "./schema.ts";

const MIGRATIONS = new URL("../../drizzle", import.meta.url).pathname;

export function memoryDatabase(): Database {
  const sqlite = new Database(":memory:");
  sqlite.run("PRAGMA foreign_keys = ON");
  disableLegacyAlterTable(sqlite);
  return sqlite;
}

export function seedSettings(db: DbOrTx, currencyCode = "INR", timezone = "UTC"): void {
  db.insert(schema.settings).values({ id: SETTINGS_ID, currencyCode, timezone }).run();
}

/** A migrated in-memory ledger, with an INR household row unless told otherwise. */
export function migratedTestDb(opts: { seedSettings?: boolean; currencyCode?: string } = {}): Db {
  const db = drizzle(memoryDatabase(), { schema });
  migrate(db, { migrationsFolder: MIGRATIONS });
  if (opts.seedSettings !== false) seedSettings(db, opts.currencyCode);
  return db;
}
