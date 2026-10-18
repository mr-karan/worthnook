import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, expect, test } from "vitest";

import * as schema from "./schema.ts";
import { memoryDatabase } from "./test_database.ts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** The migrations folder as a database that never ran 0001 saw it. */
function baselineOnly(): string {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-migrations-"));
  directories.push(directory);
  cpSync("./drizzle", directory, { recursive: true });
  const journalPath = join(directory, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: Array<{ tag: string }> };
  journal.entries = journal.entries.filter((entry) => entry.tag.startsWith("0000_"));
  writeFileSync(journalPath, JSON.stringify(journal));
  return directory;
}

// Confirmed duplicates already counted in no total, so deleting them must leave every figure as it was.
test("0001 deletes confirmed duplicates with their tags and capture links, and every total stays the same", () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: baselineOnly() });
  sqlite.run(`INSERT INTO accounts (id, name) VALUES ('bank', 'Bank'), ('card', 'Card')`);
  sqlite.run(`INSERT INTO tags (id, name) VALUES ('trip', 'Trip')`);
  sqlite.run(`INSERT INTO transactions (id, account_id, amount_cents, date, origin, origin_ref, reviewed_at, reviewed_by, duplicate_of_transaction_id) VALUES
    ('spend', 'bank', -50000, '2026-09-01', 'statement', 'stmt:1', 1, 'p1', NULL),
    ('spend-sms', 'bank', -50000, '2026-09-01', 'sms', 'sms:ref:1', 1, 'p1', 'spend'),
    ('salary', 'bank', 900000, '2026-09-01', 'manual', NULL, NULL, NULL, NULL),
    ('out', 'bank', -2000, '2026-09-02', 'manual', NULL, NULL, NULL, NULL),
    ('dup-out', 'bank', -3000, '2026-09-02', 'manual', NULL, NULL, NULL, 'out'),
    ('dup-in', 'card', 3000, '2026-09-02', 'transfer', NULL, NULL, NULL, 'out')`);
  sqlite.run(`UPDATE transactions SET transfer_group_id = 'g', transfer_account_id = 'card' WHERE id = 'dup-out'`);
  sqlite.run(`UPDATE transactions SET transfer_group_id = 'g', transfer_account_id = 'bank' WHERE id = 'dup-in'`);
  sqlite.run(`INSERT INTO transaction_tags (transaction_id, tag_id) VALUES ('spend', 'trip'), ('spend-sms', 'trip')`);
  sqlite.run(`INSERT INTO review_decisions (kind, transaction_id, decided_at, decided_by) VALUES ('card_payment_not', 'salary', 1, 'p1')`);
  sqlite.run(`INSERT INTO sms_captures (id, sender, body, received_at, source_ref, status, transaction_id, draft_json) VALUES
    ('linked', 'BANK', 'Rs 500 spent', 1, 'hash-1', 'linked', 'spend-sms', NULL),
    ('waiting', 'BANK', 'Rs 90 spent', 2, 'hash-2', 'draft', NULL, '{"amountCents":9000}')`);
  const counted = `SELECT count(*) AS rows, sum(plan_amount_cents) AS plan, sum(amount_cents) AS native FROM transactions WHERE duplicate_of_transaction_id IS NULL`;
  const byAccount = `SELECT account_id AS accountId, sum(amount_cents) AS cents FROM transactions WHERE duplicate_of_transaction_id IS NULL GROUP BY account_id ORDER BY account_id`;
  const before = { totals: sqlite.query(counted).get(), accounts: sqlite.query(byAccount).all() };

  migrate(db, { migrationsFolder: "./drizzle" });

  expect({
    totals: sqlite.query(counted.replace(" WHERE duplicate_of_transaction_id IS NULL", "")).get(),
    accounts: sqlite.query(byAccount.replace(" WHERE duplicate_of_transaction_id IS NULL", "")).all(),
  }).toEqual(before);
  expect(sqlite.query(`SELECT id FROM transactions ORDER BY id`).all()).toEqual([{ id: "out" }, { id: "salary" }, { id: "spend" }]);
  expect(sqlite.query(`SELECT transaction_id AS id FROM transaction_tags`).all()).toEqual([{ id: "spend" }]);
  expect(sqlite.query(`SELECT id, status, transaction_id AS transactionId, parse_error AS parseError FROM sms_captures ORDER BY id`).all()).toEqual([
    { id: "linked", status: "linked", transactionId: null, parseError: null },
    { id: "waiting", status: "unreadable", transactionId: null, parseError: "Not booked" },
  ]);
  const columns = sqlite.query(`PRAGMA table_info(transactions)`).all().map((column) => (column as { name: string }).name);
  expect(columns).not.toContain("duplicate_of_transaction_id");
  expect(columns).not.toContain("reviewed_at");
  expect(columns).not.toContain("reviewed_by");
  expect(sqlite.query(`SELECT name FROM sqlite_master WHERE name IN ('review_decisions', 'idx_tx_reviewed_at', 'idx_tx_duplicate_of')`).all()).toEqual([]);
  expect(sqlite.query(`PRAGMA integrity_check`).get()).toEqual({ integrity_check: "ok" });
  expect(sqlite.query(`PRAGMA foreign_key_check`).all()).toEqual([]);
  sqlite.close();
});
