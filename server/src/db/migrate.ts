import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Database } from "bun:sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

import { loadConfig } from "../config.ts";
import { log } from "../log.ts";
import { getDb, getSqliteConnection } from "./index.ts";
import type { Db } from "./index.ts";

interface JournalEntry {
  when: number;
  tag: string;
}

/** Tags `migrate()` will apply: everything newer than the last applied `created_at`, as drizzle decides (0 on a fresh database). */
function pendingMigrationTags(sqlite: Database, migrationsFolder: string): string[] {
  let appliedThrough = 0;
  try {
    const row = sqlite
      .query<{ created_at: number }, []>(`SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1`)
      .get();
    appliedThrough = row?.created_at ?? 0;
  } catch {
    appliedThrough = 0; // table doesn't exist yet
  }
  const journal = JSON.parse(
    readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as { entries: JournalEntry[] };
  return journal.entries.filter((e) => e.when > appliedThrough).map((e) => e.tag);
}

export function migrateAndLog(
  db: Db,
  sqlite: Database,
  migrationsFolder = "./drizzle",
): void {
  const pending = pendingMigrationTags(sqlite, migrationsFolder);
  migrate(db, { migrationsFolder });
  if (pending.length === 0) {
    log.info("schema_up_to_date");
    return;
  }
  for (const tag of pending) log.info("migration_applied", { name: tag });
}

if (import.meta.main) {
  const db = getDb(loadConfig().dbPath);
  migrateAndLog(db, getSqliteConnection());
}
