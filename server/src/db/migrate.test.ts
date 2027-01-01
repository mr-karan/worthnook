import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test, vi } from "vitest";
import { drizzle } from "drizzle-orm/bun-sqlite";

import { ConfigError } from "../config.ts";
import { migrateAndLog } from "./migrate.ts";
import * as schema from "./schema.ts";
import { memoryDatabase } from "./test_database.ts";

test("a ledger a newer version has updated is refused before anything is written, and the same version opens it again", () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrateAndLog(db, sqlite);
  migrateAndLog(db, sqlite);
  const latest = () => sqlite.query<{ at: number; n: number }, []>("SELECT max(created_at) AS at, count(*) AS n FROM __drizzle_migrations").get()!;
  const known = latest();
  sqlite.run("INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('later', ?)", [known.at + 1]);
  const before = sqlite.query("SELECT total_changes() AS n").get();
  expect(() => migrateAndLog(db, sqlite)).toThrow(ConfigError);
  expect(() => migrateAndLog(db, sqlite)).toThrow(/^A newer version of Worthnook has updated this ledger/);
  expect(sqlite.query("SELECT total_changes() AS n").get()).toEqual(before);
  vi.restoreAllMocks();
});

test("0013 keeps every bill and transaction, with no end date, author or reconciliation made up", () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const older = mkdtempSync(join(tmpdir(), "worthnook-migrate-"));
  cpSync("./drizzle", older, { recursive: true });
  const journalPath = join(older, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { idx: number }[] };
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.filter(entry => entry.idx < 13) }));
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrateAndLog(db, sqlite, older);
  rmSync(older, { recursive: true });
  for (const cadence of ["weekly", "monthly", "quarterly", "yearly"]) {
    sqlite.run("INSERT INTO recurrences (id, name, account_id, amount_cents, cadence, next_due_date, anchor_day, notes) VALUES (?, ?, 'a', -500, ?, '2026-01-31', ?, 'note')",
      [cadence, cadence, cadence, cadence === "weekly" ? null : 31]);
  }
  sqlite.run("INSERT INTO transactions (id, account_id, amount_cents, date, cleared, recurrence_id) VALUES ('t', 'a', -500, '2026-01-31', 1, 'monthly')");
  const bills = sqlite.query("SELECT * FROM recurrences ORDER BY id").all() as object[];
  const transactions = sqlite.query("SELECT * FROM transactions").all() as object[];
  migrateAndLog(db, sqlite);
  expect(sqlite.query("SELECT * FROM recurrences ORDER BY id").all()).toEqual(bills.map(bill => ({ ...bill, end_date: null })));
  expect(sqlite.query("SELECT * FROM transactions").all()).toEqual(transactions.map(row => ({ ...row, created_by_user_id: null, reconciled_at: null, location: null })));
  sqlite.run("UPDATE recurrences SET cadence = 'once' WHERE id = 'yearly'");
  expect(() => sqlite.run("UPDATE recurrences SET cadence = 'daily'")).toThrow();
  vi.restoreAllMocks();
});
