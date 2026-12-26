import { type Changes, Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  configureSqliteConnection,
  optimizeSqlite,
  scheduleSqliteOptimize,
} from "./index.ts";

const directories: string[] = [];
const databases: Database[] = [];
const timers: NodeJS.Timeout[] = [];

afterEach(() => {
  for (const timer of timers.splice(0)) clearInterval(timer);
  for (const database of databases.splice(0)) database.close();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

class RecordingDatabase extends Database {
  readonly statements: string[] = [];

  override run<ParamsType extends SQLQueryBindings[]>(sql: string, ...bindings: ParamsType[]): Changes {
    this.statements.push(sql);
    return super.run(sql, ...bindings);
  }
}

function fileDatabase() {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-server-db-"));
  directories.push(directory);
  const database = new RecordingDatabase(join(directory, "worthnook.db"));
  databases.push(database);
  return database;
}

function pragma(sqlite: Database, name: string): unknown {
  return sqlite.query(`PRAGMA ${name}`).values()[0]?.[0];
}

describe("server SQLite runtime", () => {
  test("uses WAL, five-second waits, foreign keys, full sync, a 64 MB page cache and modern ALTER TABLE", () => {
    const sqlite = fileDatabase();
    configureSqliteConnection(sqlite);

    expect(pragma(sqlite, "journal_mode")).toBe("wal");
    expect(pragma(sqlite, "busy_timeout")).toBe(5000);
    expect(pragma(sqlite, "foreign_keys")).toBe(1);
    expect(pragma(sqlite, "synchronous")).toBe(2);
    expect(pragma(sqlite, "cache_size")).toBe(-65536);
    expect(pragma(sqlite, "legacy_alter_table")).toBe(0);
  });

  test("runs startup optimize and schedules unref'd ordinary optimize", async () => {
    const sqlite = fileDatabase();
    const statements = sqlite.statements;
    configureSqliteConnection(sqlite);

    optimizeSqlite(sqlite, true);
    expect(
      statements.some((statement) =>
        /PRAGMA optimize\s*=\s*0x10002/i.test(statement),
      ),
    ).toBe(true);

    const timer = scheduleSqliteOptimize(sqlite, 5);
    timers.push(timer);
    expect(timer.hasRef()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(
      statements.some((statement) => /^PRAGMA optimize$/i.test(statement)),
    ).toBe(true);
  });

  test("reports scheduled optimize failures without throwing from the timer", async () => {
    const sqlite = fileDatabase();
    configureSqliteConnection(sqlite);
    const errors: unknown[] = [];
    const timer = scheduleSqliteOptimize(sqlite, 5, (error) =>
      errors.push(error),
    );
    timers.push(timer);

    sqlite.close();
    databases.splice(databases.indexOf(sqlite), 1);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toBeInstanceOf(Error);
  });
});
