import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { ConfigError } from "../config.ts";
import { log } from "../log.ts";
import * as schema from "./schema.ts";

export type Db = ReturnType<typeof drizzle<typeof schema>>;

let _db: Db | null = null;
let _sqlite: Database | null = null;

const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export function configureSqliteConnection(sqlite: Database): void {
  // Timeout first so a second process can wait when WAL initialization needs the write lock.
  sqlite.run("PRAGMA busy_timeout = 5000");
  sqlite.run("PRAGMA journal_mode = WAL");
  sqlite.run("PRAGMA foreign_keys = ON");
  sqlite.run("PRAGMA synchronous = FULL");
  // The 2 MB default evicts mid-scan on a ledger of about 20,000 rows. This is a ceiling; pages are allocated as they are read.
  sqlite.run("PRAGMA cache_size = -65536");
  disableLegacyAlterTable(sqlite);
}

/** macOS's system SQLite (used by Bun) enables legacy ALTER TABLE, which leaves CHECK constraints naming `__new_x` after a table-rebuild rename and fails it. */
export function disableLegacyAlterTable(sqlite: Database): void {
  sqlite.run("PRAGMA legacy_alter_table = OFF");
}

export function optimizeSqlite(
  sqlite: Database,
  initial = false,
): void {
  sqlite.run(initial ? "PRAGMA optimize=0x10002" : "PRAGMA optimize");
}

export function scheduleSqliteOptimize(
  sqlite: Database,
  intervalMs = MAINTENANCE_INTERVAL_MS,
  reportError: (error: unknown) => void = (error) =>
    log.warn("sqlite_optimize_failed", { err: error instanceof Error ? error.message : String(error) }),
): NodeJS.Timeout {
  const timer = setInterval(() => {
    try {
      optimizeSqlite(sqlite);
    } catch (error) {
      // Opportunistic: a transient failure must not terminate the server; startup optimize stays fail-fast.
      reportError(error);
    }
  }, intervalMs);
  timer.unref();
  return timer;
}

/** For startup maintenance only. No lazy default path: a connection must never open anywhere but `config.dbPath`. */
export function getSqliteConnection(): Database {
  if (!_sqlite) throw new Error("getDb(databasePath) must run before getSqliteConnection()");
  return _sqlite;
}

function openDatabase(path: string): Database {
  try {
    mkdirSync(dirname(path), { recursive: true });
    const sqlite = new Database(path);
    configureSqliteConnection(sqlite);
    return sqlite;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (!/^(EACCES|EPERM|EROFS|ENOTDIR|ENOENT|SQLITE_(CANTOPEN|READONLY))/.test(code)) throw error;
    throw new ConfigError(`Could not open the ledger at ${path}. Check that Worthnook's user can write to that folder and the files in it.`, { cause: error });
  }
}

export function getDb(databasePath: string): Db {
  if (_db) return _db;
  const path = resolve(databasePath);
  const sqlite = openDatabase(path);
  _sqlite = sqlite;
  _db = drizzle(sqlite, { schema });
  return _db;
}
