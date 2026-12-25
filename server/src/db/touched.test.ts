import { Database } from "bun:sqlite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { type DbOrTx, recordCommand } from "../repos/command.ts";
import { configureSqliteConnection, type Db } from "./index.ts";
import { ProjectionValidationError, validateProjectedState } from "./integrity.ts";
import * as schema from "./schema.ts";
import { migratedTestDb } from "./test_database.ts";
import { TOUCHED_CHECKS } from "./touched.ts";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** A ledger on disk, so a second connection can write to it. */
function fileLedger(): { db: Db; path: string } {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-touched-"));
  const path = join(directory, "ledger.db");
  const sqlite = new Database(path);
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }), () => sqlite.close());
  configureSqliteConnection(sqlite);
  sqlite.run("PRAGMA synchronous = OFF");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: new URL("../../drizzle", import.meta.url).pathname });
  return { db, path };
}

const run = (db: DbOrTx, statement: string) => db.run(sql.raw(statement));

function rejection(check: () => void): string | null {
  try {
    check();
    return null;
  } catch (error) {
    if (error instanceof ProjectionValidationError) return `${error.status} ${error.code} ${error.message}`;
    throw error;
  }
}

/** Counts full checks by the text of the first one, which drizzle prepares each time it runs. */
function countFullChecks(db: Db): () => number {
  let count = 0;
  const client = db.$client;
  const prepare = client.prepare.bind(client);
  client.prepare = ((text: string, ...rest: []) => {
    if (text.startsWith("SELECT 'categories/'") && !text.includes("touched_rows")) count += 1;
    return prepare(text, ...rest);
  }) as typeof client.prepare;
  return () => count;
}

const BASE = `
  INSERT INTO accounts (id, name) VALUES ('a0', 'A'), ('a1', 'B'), ('a2', 'C');
  INSERT INTO category_groups (id, name) VALUES ('g0', 'G'), ('g1', 'H');
  INSERT INTO categories (id, group_id, name) VALUES ('c0', 'g0', 'C'), ('c1', 'g1', 'D');
  INSERT INTO recurrences (id, name, account_id, category_id, amount_cents, cadence, next_due_date)
    VALUES ('r0', 'Rent', 'a0', 'c0', -100, 'monthly', '2026-08-01');
  INSERT INTO budgets VALUES ('c0', '2026-07', 100);
  INSERT INTO category_targets (category_id, kind, behavior, amount_cents) VALUES ('c0', 'monthly', 'refill', 100);
  INSERT INTO payee_categories (normalized_payee, category_id) VALUES ('p0', 'c0');
  INSERT INTO transactions (id, account_id, category_id, amount_cents, date, recurrence_id) VALUES ('t0', 'a0', 'c0', -5, '2026-07-01', 'r0');
  INSERT INTO transactions (id, account_id, amount_cents, date, origin, transfer_account_id, transfer_group_id)
    VALUES ('t1', 'a0', -9, '2026-07-02', 'transfer', 'a1', 'x0'), ('t2', 'a1', 9, '2026-07-02', 'transfer', 'a0', 'x0');
`;

/** A valid ledger whose connection already trusts its state. */
function trustedLedger() {
  const { db, path } = fileLedger();
  db.$client.run(BASE);
  recordCommand(db, () => {});
  return { db, path, client: db.$client };
}

describe("a command after a validated one", () => {
  test("runs no full check for ordinary writes, and none twice for a rejected one", () => {
    const { db } = trustedLedger();
    const full = countFullChecks(db);
    recordCommand(db, (tx) => run(tx, "UPDATE transactions SET category_id = 'c1' WHERE id = 't0'"));
    recordCommand(db, (tx) => run(tx, "DELETE FROM transactions WHERE transfer_group_id = 'x0'"));
    expect(full()).toBe(0);
    expect(() => recordCommand(db, (tx) => run(tx, "UPDATE transactions SET category_id = 'gone' WHERE id = 't0'")))
      .toThrow("transactions/t0.categoryId references missing entity gone");
    expect(full()).toBe(1);
    recordCommand(db, (tx) => run(tx, "UPDATE transactions SET category_id = 'c0' WHERE id = 't0'"));
    expect(full()).toBe(1);
  });

  test("reports the same first reason as the full check when several rows are broken", () => {
    const { db } = trustedLedger();
    let expected: string | null = null;
    const actual = rejection(() => recordCommand(db, (tx) => {
      run(tx, "UPDATE payee_categories SET category_id = 'gone'");
      run(tx, "UPDATE transactions SET date = 'never'");
      expected = rejection(() => validateProjectedState(tx));
    }));
    expect(actual).toBe(expected);
    expect(actual).toMatch(/^422 projection_invalid transactions\//);
  });

  test.each([
    ["a deleted account", "DELETE FROM accounts WHERE id = 'a0'"],
    ["a deleted group", "DELETE FROM category_groups WHERE id = 'g0'"],
    ["a deleted category", "DELETE FROM categories WHERE id = 'c0'"],
    ["a deleted bill", "DELETE FROM recurrences WHERE id = 'r0'"],
    ["a renamed account", "UPDATE accounts SET id = 'a9' WHERE id = 'a1'"],
    ["a renamed group", "UPDATE category_groups SET id = 'g9' WHERE id = 'g0'"],
    ["a table emptied without WHERE", "DELETE FROM accounts"],
    ["one transfer leg deleted", "DELETE FROM transactions WHERE id = 't1'"],
    ["a leg moved to a new transfer", "UPDATE transactions SET transfer_group_id = 'x9' WHERE id = 't1'"],
    ["a leg replaced by a plain row", "INSERT OR REPLACE INTO transactions (id, account_id, amount_cents, date) VALUES ('t1', 'a0', 1, '2026-07-01')"],
    ["a leg removed by a renamed row", "UPDATE OR REPLACE transactions SET id = 't1' WHERE id = 't0'"],
    ["a leg removed by a rowid conflict", "INSERT OR REPLACE INTO transactions (rowid, id, account_id, amount_cents, date) SELECT rowid, 'new', 'a0', 1, '2026-07-01' FROM transactions WHERE id = 't1'"],
    ["an account removed by a rowid conflict", "INSERT OR REPLACE INTO accounts (rowid, id, name) SELECT rowid, 'new', 'N' FROM accounts WHERE id = 'a0'"],
    ["an upsert that breaks the row it hits", "INSERT INTO budgets VALUES ('c0', '2026-07', 1) ON CONFLICT DO UPDATE SET assigned_cents = 0.5"],
    ["a budget moved to a bad month", "UPDATE budgets SET month = '2026-13'"],
    ["a third leg", "INSERT INTO transactions (id, account_id, amount_cents, date, transfer_account_id, transfer_group_id) VALUES ('t3', 'a0', -9, '2026-07-02', 'a1', 'x0')"],
  ])("refuses %s", (_name, statement) => {
    const { db } = trustedLedger();
    expect(rejection(() => recordCommand(db, (tx) => run(tx, statement)))).toMatch(/^422 projection_invalid /);
    expect(rejection(() => validateProjectedState(db))).toBeNull();
  });

  test.each(["ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"])("INSERT OR %s records the same row twice without failing", (policy) => {
    const { db } = trustedLedger();
    recordCommand(db, (tx) => {
      for (const id of ["a3", "a3"]) {
        run(tx, `DELETE FROM accounts WHERE id = '${id}'`);
        run(tx, `INSERT OR ${policy} INTO accounts (id, name) VALUES ('${id}', 'N')`);
      }
    });
    expect(db.$client.query("SELECT count(*) FROM accounts WHERE id = 'a3'").values()).toEqual([[1]]);
  });
});

describe("a write outside commands", () => {
  const GARBAGE = "UPDATE transactions SET date = 'never' WHERE id = 't0'";
  const REASON = /transactions\/t0\.date is not a real/;
  const harmless = (tx: DbOrTx) => run(tx, "UPDATE accounts SET name = 'Z' WHERE id = 'a2'");

  test("on this connection blocks later commands until it is repaired", () => {
    const { db, client } = trustedLedger();
    client.run(GARBAGE);
    for (let i = 0; i < 2; i++) expect(() => recordCommand(db, harmless)).toThrow(REASON);
    recordCommand(db, (tx) => run(tx, "UPDATE transactions SET date = '2026-07-01' WHERE id = 't0'"));
    recordCommand(db, harmless);
  });

  test("on another connection does too", () => {
    const { db, path } = trustedLedger();
    const other = new Database(path);
    cleanups.push(() => other.close());
    other.run(GARBAGE);
    for (let i = 0; i < 2; i++) expect(() => recordCommand(db, harmless)).toThrow(REASON);
    other.run("UPDATE transactions SET date = '2026-07-01' WHERE id = 't0'");
    recordCommand(db, harmless);
  });

  test("a rolled back outer transaction cannot make its state trusted", () => {
    const { db, path, client } = trustedLedger();
    const other = new Database(path);
    cleanups.push(() => other.close());
    other.run(GARBAGE);
    expect(() => client.transaction(() => {
      client.run("UPDATE transactions SET date = '2026-07-01' WHERE id = 't0'");
      recordCommand(db, harmless);
      throw new Error("outer rollback");
    })()).toThrow("outer rollback");
    expect(() => recordCommand(db, harmless)).toThrow(REASON);
  });

  test.each([
    ["a dropped trigger", "DROP TRIGGER temp.touched_transactions_update", ""],
    ["recursive_triggers turned off", "PRAGMA recursive_triggers = OFF", ""],
    ["a rebuilt table", "ALTER TABLE transactions RENAME TO old_transactions; CREATE TABLE transactions AS SELECT * FROM old_transactions", ""],
    ["a rebuilt table, then a tracked command", "ALTER TABLE transactions RENAME TO old_transactions; CREATE TABLE transactions AS SELECT * FROM old_transactions", "command"],
  ])("is still seen after %s", (_name, change, then) => {
    const { db, client } = trustedLedger();
    client.run(change);
    if (then) recordCommand(db, harmless);
    client.run(GARBAGE);
    expect(() => recordCommand(db, harmless)).toThrow(REASON);
  });
});

// Below about a hundred rows SQLite may prefer a scan, which is as cheap there.
test("scoped checks reach transactions by key, with and without statistics", () => {
  const { db, client } = trustedLedger();
  client.run(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
    INSERT INTO transactions (id, account_id, amount_cents, date) SELECT 'n' || i, 'a0', -1, '2026-07-01' FROM n`);
  for (const statistics of [false, true]) {
    if (statistics) client.run("ANALYZE");
    recordCommand(db, () => {});
    for (const { subject, sql: text } of TOUCHED_CHECKS) {
      if (subject !== "transactions" && subject !== "transfers") continue;
      const plan = client.query<{ detail: string }, []>(`EXPLAIN QUERY PLAN ${text}`).all().map((row) => row.detail);
      expect(plan.filter((step) => /^SCAN (?!touched_rows)/.test(step)), plan.join("\n")).toEqual([]);
    }
  }
});

// The full check is the oracle: at the end of every random command it must agree with recordCommand, reason included.
describe("random commands", () => {
  function randomSource(seed: number) {
    let state = seed;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    };
    return {
      chance: (p: number) => next() < p,
      pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
      int: (limit: number) => Math.floor(next() * limit),
    };
  }
  type Random = ReturnType<typeof randomSource>;
  type Column = (r: Random) => string;

  const BAD = 0.03;
  const id = (prefix: string, count: number): Column => (r) => `'${prefix}${r.int(count)}'`;
  const ref = (prefix: string, count: number): Column => (r) => (r.chance(BAD) ? "'gone'" : `'${prefix}${r.int(count)}'`);
  const maybe = (column: Column): Column => (r) => (r.chance(0.5) ? "NULL" : column(r));
  const oneOf = (good: readonly string[], bad: readonly string[]): Column => (r) => r.pick(bad.length > 0 && r.chance(BAD) ? bad : good);
  const money = oneOf(["-500", "700", "1"], ["0.5", "9007199254740992", "'x'"]);
  const date = oneOf(["'2026-07-01'", "'2024-02-29'"], ["'2026-02-30'", "'never'"]);

  const TABLES: Record<string, { key: string[]; columns: Record<string, Column> }> = {
    accounts: { key: ["id"], columns: {
      id: id("a", 4), name: () => "'N'", kind: oneOf(["'credit_card'", "'credit_card'", "'checking'"], []), opening_balance_cents: money,
      statement_day: oneOf(["NULL"], ["5", "40"]) } },
    category_groups: { key: ["id"], columns: { id: id("g", 3), name: () => "'N'" } },
    categories: { key: ["id"], columns: { id: id("c", 5), group_id: ref("g", 3), name: () => "'N'" } },
    budgets: { key: ["category_id", "month"], columns: {
      category_id: ref("c", 5), month: oneOf(["'2026-07'", "'2026-08'"], ["'2026-13'", "'0000-01'"]), assigned_cents: money } },
    category_targets: { key: ["category_id"], columns: {
      category_id: ref("c", 5), kind: oneOf(["'monthly'"], ["'weekly'", "'odd'"]), behavior: oneOf(["'refill'"], ["NULL"]), amount_cents: oneOf(["5"], ["0", "1.5"]) } },
    recurrences: { key: ["id"], columns: {
      id: id("r", 3), name: () => "'N'", account_id: ref("a", 4), category_id: maybe(ref("c", 5)), amount_cents: money,
      cadence: () => "'monthly'", next_due_date: date, anchor_day: oneOf(["NULL", "31"], ["32"]) } },
    payee_categories: { key: ["normalized_payee"], columns: { normalized_payee: id("p", 4), category_id: ref("c", 5) } },
    transactions: { key: ["id"], columns: {
      id: id("t", 12), account_id: ref("a", 4), category_id: maybe(ref("c", 5)), amount_cents: money, date,
      recurrence_id: maybe(ref("r", 3)), transfer_account_id: oneOf(["NULL"], ["'a0'"]), transfer_group_id: oneOf(["NULL"], ["'x0'", "'x1'"]),
      origin: oneOf(["'manual'"], ["'transfer'"]) } },
  };
  const NAMES = [...Object.keys(TABLES), "transactions", "transactions", "transactions"];

  function transfer(r: Random): string {
    const group = `'x${r.int(4)}'`;
    if (r.chance(0.25)) return `UPDATE transactions SET amount_cents = ${r.chance(0.2) ? "3" : "-amount_cents"} WHERE transfer_group_id = ${group}`;
    if (r.chance(0.2)) return `UPDATE transactions SET transfer_group_id = 'x${r.int(4)}' WHERE transfer_group_id = ${group}`;
    if (r.chance(0.2)) return `DELETE FROM transactions WHERE transfer_group_id = ${group}${r.chance(0.3) ? " AND amount_cents < 0" : ""}`;
    const [from, to] = r.pick([[0, 1], [1, 2], [3, 0]] as const);
    const [first, second] = [r.int(12), r.int(12)];
    const leg = (key: number, account: number, other: number, cents: number) =>
      `('t${key}', 'a${account}', ${cents}, '2026-07-03', 'transfer', 'a${other}', ${group})`;
    return `INSERT ${r.pick(["", "OR REPLACE ", "OR IGNORE "])}INTO transactions (id, account_id, amount_cents, date, origin, transfer_account_id, transfer_group_id)
      VALUES ${leg(first, from, to, -9)}${r.chance(0.1) ? "" : `, ${leg(second, to, from, r.chance(BAD) ? 8 : 9)}`}`;
  }

  function statement(r: Random): string {
    if (r.chance(0.2)) return transfer(r);
    const name = r.pick(NAMES);
    const { key, columns } = TABLES[name]!;
    const all = Object.keys(columns);
    const where = `${key[0]} = ${columns[key[0]!]!(r)}`;
    const roll = r.int(20);
    if (roll < 3) return `DELETE FROM ${name} WHERE ${where}`;
    if (roll < 4) return `DELETE FROM ${name}${r.chance(0.2) ? "" : ` WHERE ${where}`}`;
    if (roll < 10) {
      const changed = r.chance(0.15) ? key : all.filter((column) => !key.includes(column) && r.chance(0.4));
      if (changed.length === 0) return `UPDATE ${name} SET ${key[0]} = ${key[0]}`;
      return `UPDATE ${r.pick(["", "OR REPLACE ", "OR IGNORE "])}${name} SET ${changed.map((c) => `${c} = ${columns[c]!(r)}`).join(", ")} WHERE ${where}`;
    }
    const values = all.map((column) => columns[column]!(r)).join(", ");
    if (roll < 11) return `INSERT OR REPLACE INTO ${name} (rowid, ${all.join(", ")}) VALUES (${1 + r.int(8)}, ${values})`;
    if (roll < 14) return `INSERT INTO ${name} (${all.join(", ")}) VALUES (${values}) ON CONFLICT DO UPDATE SET ${all.filter((c) => !key.includes(c)).map((c) => `${c} = excluded.${c}`).join(", ")}`;
    return `INSERT ${r.pick(["", "OR REPLACE ", "OR IGNORE ", "OR FAIL "])}INTO ${name} (${all.join(", ")}) VALUES (${values})`;
  }

  /** A constraint error undoes only its own statement, so a command may carry on after it. */
  function attempt(db: DbOrTx, text: string): void {
    try {
      run(db, text);
    } catch (error) {
      if (!/constraint failed|constraint/i.test(`${String(error)} ${String((error as Error).cause)}`)) throw error;
    }
  }

  const everything = (client: Database) => JSON.stringify(Object.keys(TABLES).map((name) => client.query(`SELECT rowid, * FROM ${name} ORDER BY rowid`).values()));

  test.each([1, 2, 3, 4, 5, 6])("get the full check's verdict, seed %i", (seed) => {
    const r = randomSource(seed * 7919);
    const { db, path, client } = trustedLedger();
    const other = new Database(path);
    cleanups.push(() => other.close());
    other.run("PRAGMA busy_timeout = 1000");
    other.run("PRAGMA synchronous = OFF");
    other.run("PRAGMA recursive_triggers = ON");
    const full = countFullChecks(db);
    const seen = { accepted: 0, rejected: 0, scopedOnly: 0, aborted: 0, outside: 0 };

    for (let step = 0; step < 1500; step++) {
      // Garbage or valid rows that arrive outside commands, from either connection.
      if (r.chance(0.04)) {
        seen.outside += 1;
        const writer = r.chance(0.5) ? client : other;
        for (let i = 0; i < 2; i++) attempt(drizzle(writer, { schema }), statement(r));
      }

      const abort = r.chance(0.05);
      const outer = r.chance(0.04) ? r.pick(["COMMIT", "ROLLBACK"]) : null;
      const before = everything(client);
      const log: string[] = [];
      let expected: string | null = null;
      let oracleChecks = 0;
      const step1 = (tx: DbOrTx) => {
        const text = statement(r);
        log.push(text);
        attempt(tx, text);
      };
      if (outer) {
        client.run("BEGIN");
        step1(db);
      }
      const startChecks = full();
      let actual: string | null = null;
      let aborted = false;
      try {
        actual = rejection(() => recordCommand(db, (tx) => {
          for (let i = 1 + r.int(3); i > 0; i--) {
            if (r.chance(0.15)) recordCommand(db, step1);
            else if (r.chance(0.1)) {
              run(tx, "SAVEPOINT part");
              step1(tx);
              run(tx, r.chance(0.6) ? "ROLLBACK TO part" : "RELEASE part");
            } else step1(tx);
          }
          const from = full();
          expected = rejection(() => validateProjectedState(tx));
          oracleChecks = full() - from;
          if (abort) throw new Error("aborted");
        }));
      } catch (error) {
        if (!abort || (error as Error).message !== "aborted") throw error;
        aborted = true;
      }
      if (outer) client.run(outer);

      if (aborted) seen.aborted += 1;
      else {
        expect(actual, `seed ${seed}, step ${step}\n${log.join("\n")}`).toBe(expected);
        if (actual === null) seen.accepted += 1;
        else seen.rejected += 1;
        if (full() - startChecks === oracleChecks) seen.scopedOnly += 1;
      }
      if (!outer && (aborted || actual !== null)) expect(everything(client)).toBe(before);

      // Mend what outside garbage broke, so most commands start from a valid ledger.
      if (r.chance(0.3) && rejection(() => validateProjectedState(db)) !== null) {
        client.run(Object.keys(TABLES).map((name) => `DELETE FROM ${name}`).join(";"));
        client.run(BASE);
      }
    }
    // The run means little unless every kind of outcome is common and most accepted commands skipped the full check.
    expect(seen.accepted).toBeGreaterThan(300);
    expect(seen.rejected).toBeGreaterThan(200);
    expect(seen.scopedOnly).toBeGreaterThan(seen.accepted / 2);
    expect(seen.aborted).toBeGreaterThan(30);
    expect(seen.outside).toBeGreaterThan(30);
  }, 60_000);
});

test("an in-memory ledger and a handle without a client are validated too", () => {
  const db = migratedTestDb();
  const orphan = (tx: DbOrTx) => run(tx, "INSERT INTO payee_categories (normalized_payee, category_id) VALUES ('p', 'gone')");
  recordCommand(db, () => {});
  expect(() => recordCommand(db, orphan)).toThrow(/references missing category gone/);
  expect(() => db.transaction((tx) => recordCommand(tx, orphan))).toThrow(/references missing category gone/);
});
