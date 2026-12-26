import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

import { seedSettings } from "../db/test_database.ts";
import { configureSqliteConnection } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { recordCommand } from "./command.ts";

test("another process cannot write between a command's checks and its save", () => {
  const dir = mkdtempSync(join(tmpdir(), "worthnook-lock-"));
  const open = () => { const sqlite = new Database(join(dir, "ledger.db")); configureSqliteConnection(sqlite); return sqlite; };
  const ours = open(), theirs = open();
  try {
    const db = drizzle(ours, { schema });
    migrate(db, { migrationsFolder: "./drizzle" });
    seedSettings(db);
    // Both connections are in this thread, so waiting for the lock would only wait for the timeout.
    theirs.run("PRAGMA busy_timeout = 0");
    const theirWrite = () => theirs.run("UPDATE settings SET salary_day = 5");

    recordCommand(db, tx => {
      expect(tx.select().from(schema.accounts).all()).toEqual([]);
      expect(theirWrite).toThrow("database is locked");
      tx.insert(schema.accounts).values({ id: "ours", name: "Ours", kind: "cash" }).run();
    });

    expect(db.select({ id: schema.accounts.id }).from(schema.accounts).all()).toEqual([{ id: "ours" }]);
    theirWrite();
  } finally {
    ours.close();
    theirs.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
