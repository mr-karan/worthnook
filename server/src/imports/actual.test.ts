import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { withBalances } from "../accounts/balances.ts";
import * as schema from "../db/schema.ts";
import { computeBudgetPlan } from "../repos/budget.ts";
import { recordCommand } from "../repos/command.ts";
import { readActual } from "./actual.ts";
import figures from "./fixtures/actual.json" with { type: "json" };
import { importLedger } from "./test_support.ts";

// Real exports of made-up budgets, with the figures Actual showed for them. cards and late come from version 25.12, the rest from 26.12.
const fixture = (name: string) => new Uint8Array(readFileSync(`${import.meta.dirname}/fixtures/${name}.zip`));
beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-12-27T09:00:00Z"), toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); });

const setup = (options = {}) => importLedger({ path: "/actual", name: "budget.zip", ...options });
type Ledger = ReturnType<typeof setup>;
const make = (name: string) => ({ name, action: "new", kind: name.startsWith("Card") ? "credit_card" : "checking" });

/** Chooses what the preview asks for: a kind for every account, and refund or income for money in without a category. */
async function decide(ledger: Ledger, file: Uint8Array<ArrayBuffer>, more: Record<string, unknown> = {}) {
  const first = await ledger.upload(file, { currency: "INR" });
  expect(first.status, first.body.error).toBe(200);
  const accounts = first.body.fileAccounts.map((a: any) => make(a.name));
  const second = await ledger.upload(file, { currency: "INR", accounts, ...more });
  const inflows = second.body.refused.filter((r: any) => r.code === "inflow_needs_category")
    .map((r: any) => ({ row: r.row, kind: "income", category: "Other income" }));
  return { currency: "INR", accounts, inflows, ...more };
}

test.each(["awkward", "cards", "inflows", "late", "tracking"] as const)("%s: every figure is Actual's, or the preview says why not", async name => {
  const ledger = setup(), { db } = ledger, expected = figures[name];
  const before = ledger.dump(), file = fixture(name);
  const { preview, changeId } = await ledger.save(file, await decide(ledger, file));

  const balances = withBalances(db, db.select().from(schema.accounts).all());
  expect(balances.map(a => [a.name, a.balanceCents, a.clearedBalanceCents, false, a.archived]).sort())
    .toEqual(expected.accounts.filter(a => !a[3]).sort());
  expect(preview.offBudget.map((a: any) => a.name).sort()).toEqual(expected.accounts.filter(a => a[3]).map(a => a[0]).sort());

  if (name === "tracking") {
    expect(preview).toMatchObject({ withoutPlan: "tracking", comparison: null });
    expect(db.select().from(schema.budgets).all()).toEqual([]);
  } else {
    const different: string[] = [];
    for (const [month, actual] of Object.entries(expected.months)) {
      const plan = computeBudgetPlan(db, month, "2026-12-27");
      const cells = new Map(plan.groups.flatMap(g => g.categories.map(c => [c.categoryName, c])));
      for (const [category, [assigned, activity, available]] of Object.entries(actual.categories as Record<string, number[]>)) {
        const ours = cells.get(category)!;
        expect([month, category, ours.assignedCents, ours.activityCents]).toEqual([month, category, assigned, activity]);
        if (ours.availableCents !== available) different.push(`${month} ${category}`);
      }
      if (month !== "2026-12") continue;
      const { comparison } = preview;
      expect(comparison).toMatchObject({ month, readyCents: plan.readyToAssign, actualReadyCents: actual.toBudget, unexplainedCents: 0 });
      expect(comparison.categories.map((c: any) => [c.name, c.actualCents, c.cents])).toEqual(
        Object.entries(actual.categories as Record<string, number[]>).filter(([category]) => different.includes(`${month} ${category}`))
          .map(([category, cells]) => [category, cells[2], expect.any(Number)]));
    }
    // Only a debt that Actual carries into the next month.
    expect(different).toEqual(name === "awkward" ? ["2026-10 Food", "2026-11 Food", "2026-12 Food"] : []);
  }

  expect((await ledger.undo(changeId)).status).toBe(200);
  expect(ledger.dump()).toEqual(before);
});

const parts = (c: Record<string, any>) => c.cardDebtCents + c.categoriesCents + c.withoutCategoryCents + c.heldCents + c.laterMonthsCents + c.leftOutCents + c.unexplainedCents;

test("leaving out entries or accounts is a cause of its own, next to Actual's true figures", async () => {
  const ledger = setup(), file = fixture("awkward");
  const choices = await decide(ledger, file);
  const { samples } = (await ledger.upload(file, choices)).body;
  const [salary, food] = samples;
  expect([salary.amountCents, food.category]).toEqual([200000, "Food"]);
  const { comparison } = (await ledger.upload(file, { ...choices, leaveOut: [salary.row, food.row] })).body;
  expect(comparison).toMatchObject({ actualReadyCents: 896400, categoriesCents: 0, leftOutCents: -200000, unexplainedCents: 0 });
  expect(comparison.readyCents - comparison.actualReadyCents).toBe(parts(comparison));
  expect(comparison.categories).toMatchObject([{ name: "Food", actualCents: 60700 }]);
});

test("two categories sent to one add up, and a 0 the file does not have is mentioned only if it matters", async () => {
  const ledger = setup(), { db } = ledger, file = fixture("late");
  db.insert(schema.categoryGroups).values({ id: "mine", name: "Mine" }).run();
  const id = crypto.randomUUID();
  db.insert(schema.categories).values({ id, groupId: "mine", name: "Everything" }).run();
  const choices = await decide(ledger, file, { categories: [{ name: "Food", categoryId: id }, { name: "Fun", categoryId: id }] });
  const { preview, changeId } = await ledger.save(file, choices);
  expect(preview.comparison.unexplainedCents).toBe(0);
  expect(preview.comparison.readyCents - preview.comparison.actualReadyCents).toBe(parts(preview.comparison));
  expect(preview.addedMonth).toBe("2026-09");
  expect(db.select().from(schema.budgets).all().filter(b => b.month === "2026-09")).toMatchObject([{ assignedCents: 0 }]);
  expect((await ledger.undo(changeId)).status).toBe(200);
  expect(db.select().from(schema.budgets).all()).toEqual([]);

  const noRefund = edited("late", db => { db.run("DELETE FROM transactions WHERE amount = 4000"); });
  const plain = setup();
  expect((await plain.upload(noRefund, await decide(plain, noRefund))).body.addedMonth).toBeNull();
});

test("the preview says what makes Ready to Assign differ", async () => {
  const causes = async (name: string) => {
    const ledger = setup(), file = fixture(name);
    const { cardDebtCents, categoriesCents, withoutCategoryCents, heldCents, laterMonthsCents, leftOutCents, unexplainedCents } =
      (await ledger.upload(file, await decide(ledger, file))).body.comparison;
    return { cardDebtCents, categoriesCents, withoutCategoryCents, heldCents, laterMonthsCents, leftOutCents, unexplainedCents };
  };
  const none = { cardDebtCents: 0, categoriesCents: 0, withoutCategoryCents: 0, heldCents: 0, laterMonthsCents: 0, leftOutCents: 0, unexplainedCents: 0 };
  expect(await causes("late")).toEqual(none);
  expect(await causes("cards")).toEqual({ ...none, cardDebtCents: 99000 });
  expect(await causes("awkward")).toEqual({ ...none, categoriesCents: -8000, withoutCategoryCents: -6000 });
  vi.setSystemTime(new Date("2026-11-15T09:00:00Z"));
  expect(await causes("awkward")).toEqual({ ...none, categoriesCents: -8000, withoutCategoryCents: -6000, heldCents: 10000, laterMonthsCents: -55000 });
});

/** Edits a real export, the way a stranger or a bad disk might. */
function edited(name: string, change: (db: Database) => void, wrap = zip) {
  const whole = Buffer.from(fixture(name)), start = 30 + whole.readUInt16LE(26) + whole.readUInt16LE(28);
  const db = Database.deserialize(inflateRawSync(whole.subarray(start)));
  change(db);
  const bytes = db.serialize();
  db.close();
  return wrap(Buffer.from(bytes));
}

function zip(data: Buffer, { name = "db.sqlite", size = data.length, crc = crc32(data), copies = 1 } = {}) {
  const packed = deflateRawSync(data), title = Buffer.from(name);
  const local = Buffer.alloc(30), entry = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(title.length, 26);
  entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(crc, 16);
  entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(size, 24); entry.writeUInt16LE(title.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(copies, 10); end.writeUInt32LE(30 + title.length + packed.length, 16);
  return new Uint8Array(Buffer.concat([local, title, packed, ...Array.from({ length: copies }, () => [entry, title]).flat(), end]));
}
const refusals = async (cases: Record<string, [Uint8Array<ArrayBuffer>, string]>) => {
  const { upload, dump } = setup(), before = dump();
  const found: Record<string, unknown> = {}, expected: Record<string, unknown> = {};
  for (const [what, [file, code]] of Object.entries(cases)) {
    const { status, body } = await upload(file, { currency: "INR" });
    found[what] = [status, body.code];
    expected[what] = [code === "budget_too_large" ? 413 : 422, code];
  }
  expect(found).toEqual(expected);
  expect(dump()).toEqual(before);
};
const text = (value: string) => new Uint8Array(Buffer.from(value));
const statement = (sql: string) => edited("late", db => { db.run(sql); });

test("a file that is not a sound export is refused", async () => {
  await refusals({
    "empty": [text(""), "not_actual"],
    "a CSV": [text("Date,Amount\n2026-01-01,5"), "not_actual"],
    "only the end of a zip": [text("PK\x05\x06"), "not_actual"],
    "a zip without its end": [fixture("late").slice(0, 9000), "not_actual"],
    "a zip with a piece missing": [new Uint8Array(Buffer.concat([fixture("late").slice(0, 5000), fixture("late").slice(6000)])), "damaged"],
    "another file named db.sqlite": [zip(Buffer.from("hello")), "not_actual"],
    "no db.sqlite": [zip(Buffer.from("x"), { name: "other.sqlite" }), "not_actual"],
    "the first bytes of a database": [zip(Buffer.from("SQLite format 3\0" + "x".repeat(5000))), "damaged"],
    "a database cut in half": [edited("late", () => {}, data => zip(data.subarray(0, 100_000))), "damaged"],
    "a wrong checksum": [edited("late", () => {}, data => zip(data, { crc: 1 })), "damaged"],
    "two db.sqlite": [edited("late", () => {}, data => zip(data, { copies: 2 })), "damaged"],
    "too many files": [edited("late", () => {}, data => zip(data, { copies: 101 })), "not_actual"],
    "a table missing": [statement("DROP TABLE zero_budget_months"), "unknown_version"],
    "a column missing": [statement("ALTER TABLE category_groups DROP COLUMN hidden"), "unknown_version"],
  });
}, 20_000);

/** Copies a table without its key, so rows can repeat. */
const twice = (table: string, more: string) => edited("late", db => {
  for (const { name } of db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'view'").all()) db.run(`DROP VIEW ${name}`);
  db.run(`CREATE TABLE copy AS SELECT * FROM ${table} UNION ALL ${more}`);
  db.run(`DROP TABLE ${table}`);
  db.run(`ALTER TABLE copy RENAME TO ${table}`);
});

test("a value of the wrong type or size is refused, never converted", async () => {
  await refusals({
    "text as an amount": [statement("UPDATE transactions SET amount = 'abc'"), "damaged"],
    "a fraction": [statement("UPDATE transactions SET amount = 1.5"), "damaged"],
    "an amount too large to be exact": [statement("UPDATE transactions SET amount = 9007199254740993"), "damaged"],
    "text as a deleted mark": [statement("UPDATE transactions SET tombstone = 'no'"), "damaged"],
    "a flag that is neither 0 nor 1": [statement("UPDATE transactions SET cleared = 7"), "damaged"],
    "bytes as a note": [statement("UPDATE transactions SET notes = x'ff'"), "damaged"],
    "bytes as a name": [statement("UPDATE accounts SET name = x'41'"), "damaged"],
    "text as an assigned amount": [statement("UPDATE zero_budgets SET amount = '5 euros'"), "damaged"],
    "an entry that is there twice": [twice("transactions", "SELECT * FROM transactions WHERE amount = -9000"), "damaged"],
    "a payee that is there twice": [twice("payees", "SELECT * FROM payees"), "damaged"],
    "a month that does not exist": [statement("UPDATE zero_budgets SET month = 202613"), "damaged"],
  });
}, 20_000);

test("a file brings no SQL of its own", async () => {
  const instead = (table: string, sql: string) => edited("late", db => {
    for (const { name } of db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'view'").all()) db.run(`DROP VIEW ${name}`);
    db.run("PRAGMA legacy_alter_table = ON");
    db.run(`ALTER TABLE ${table} RENAME TO real_${table}`);
    db.run(sql);
  });
  await refusals({
    "a view": [instead("transactions", "CREATE VIEW transactions AS SELECT * FROM real_transactions"), "unknown_version"],
    "a view without an end": [instead("payees", `CREATE VIEW payees AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n)
      SELECT i AS id, 'x' AS name, NULL AS transfer_acct FROM n`), "unknown_version"],
    "a virtual table": [instead("payees", "CREATE VIRTUAL TABLE payees USING fts5(id, name, transfer_acct)"), "unknown_version"],
    "a computed column": [statement("ALTER TABLE payees ADD COLUMN extra TEXT AS (hex(id))"), "unknown_version"],
    "a trigger": [statement("CREATE TRIGGER t AFTER UPDATE ON payees BEGIN DELETE FROM accounts; END"), "unknown_version"],
  });
}, 20_000);

test("a file cannot fill the memory", async () => {
  const many = (rows: number, sql: string) => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${rows}) ${sql}`;
  await refusals({
    "a zip that says it is small and unpacks to 80 MB": [zip(Buffer.alloc(80 * 1024 * 1024), { size: 10 }), "budget_too_large"],
    "a zip that says it is large": [edited("late", () => {}, data => zip(data, { size: 65 * 1024 * 1024 })), "budget_too_large"],
    "too many entries": [statement(`INSERT INTO transactions (id, acct, date, amount, tombstone) ${many(60_000, "SELECT 't' || i, (SELECT id FROM accounts), 20260901, -1, 0 FROM n")}`), "budget_too_large"],
    "too much text": [statement(`INSERT INTO transactions (id, acct, date, amount, tombstone, notes)
      ${many(20_000, "SELECT 't' || i, (SELECT id FROM accounts), 20260901, -1, 0, printf('%.*c', 1500, 'x') FROM n")}`), "budget_too_large"],
  });
}, 20_000);

test("a small file that repeats a long text is stopped before it fills the memory", async () => {
  // 200 payees with one ID turn 250 entries with a long note into 50,000.
  const file = edited("late", db => {
    for (const { name } of db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'view'").all()) db.run(`DROP VIEW ${name}`);
    db.run("DROP TABLE payees");
    db.run("CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT)");
    db.run("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200) INSERT INTO payees SELECT 'p', 'x', NULL FROM n");
    db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 249) INSERT INTO transactions (id, acct, date, amount, tombstone, description, notes)
      SELECT 't' || i, (SELECT id FROM accounts), 20260901, -1, 0, 'p', replace(printf('%.*c', 2000, 'x'), 'x', char(1)) FROM n`);
  });
  expect(file.length).toBeLessThan(100_000);
  await expect(readActual(file)).rejects.toMatchObject({ code: "budget_too_large" });
  // The reader stops by itself, also where the system does not limit its memory. It took 1.3 GB before it counted.
  const child = Bun.spawn([process.execPath, `${import.meta.dirname}/actual_reader.ts`], { env: {}, stdin: file, stdout: "pipe", timeout: 15_000 });
  expect(await new Response(child.stdout).text()).toBe('{"error":"too_large"}');
  await child.exited;
  expect(child.resourceUsage()!.maxRSS).toBeLessThan(700 * 1024 * 1024);
}, 20_000);

test("a query that would take hours is stopped, and the process is gone", async () => {
  // 40,000 parts that each belong to 40,000 entries with the same ID.
  const file = edited("late", db => {
    db.run("CREATE TABLE copy AS SELECT * FROM transactions");
    for (const { name } of db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'view'").all()) db.run(`DROP VIEW ${name}`);
    db.run("DROP TABLE transactions");
    db.run("ALTER TABLE copy RENAME TO transactions");
    db.run(`INSERT INTO transactions (id, parent_id, isChild, acct, date, amount, tombstone) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40000)
      SELECT 'same', 'same', 1, (SELECT id FROM accounts), 20260901, -1, 0 FROM n`);
  });
  const spawn = vi.spyOn(Bun, "spawn"), started = performance.now();
  await expect(readActual(file, 1)).rejects.toMatchObject({ code: "budget_too_large" });
  expect(performance.now() - started).toBeLessThan(5000);
  const child = spawn.mock.results[0]!.value as Bun.Subprocess;
  expect(child.signalCode).toBe("SIGKILL");
  expect(() => process.kill(child.pid, 0)).toThrow();
}, 20_000);

test("files sent at once are read one after the other, and a failed one doesn't hold up the next", async () => {
  const start = Bun.spawn, alive = new Set<object>();
  let most = 0;
  vi.spyOn(Bun, "spawn").mockImplementation(((...args: Parameters<typeof start>) => {
    const child = start(...args);
    most = Math.max(most, alive.add(child).size);
    void child.exited.then(() => alive.delete(child));
    return child;
  }) as typeof start);
  const [bad, good, next] = await Promise.allSettled([readActual(text("no zip")), readActual(fixture("late")), readActual(fixture("cards"))]);
  expect(bad).toMatchObject({ status: "rejected", reason: { code: "not_actual" } });
  expect([good.status, next.status]).toEqual(["fulfilled", "fulfilled"]);
  expect(Bun.spawn).toHaveBeenCalledTimes(3);
  expect(most).toBe(1);
});

test("the reader gets the file and nothing else", async () => {
  vi.stubEnv("WORTHNOOK_SECRET_FOR_TEST", "secret");
  const spawn = vi.spyOn(Bun, "spawn");
  await readActual(fixture("late"));
  const [command, options] = spawn.mock.calls[0] as unknown as [string[], { env: object }];
  expect(options.env).toEqual({});
  expect(command.join(" ")).not.toMatch(/\.db|secret/);
  vi.unstubAllEnvs();
});

test("the same budget twice adds only what is new, and a skipped account turns its transfers into entries", async () => {
  const ledger = setup(), file = fixture("cards");
  const choices = await decide(ledger, file);
  const without = { ...choices, accounts: choices.accounts.map((a: any) => a.name === "Card paid" ? { name: a.name, action: "skip" } : a) };
  const first = await ledger.save(file, without);
  const paid = ledger.entries().filter(e => e.payeeName === "Card paid");
  expect(paid.length).toBeGreaterThan(0);
  expect(paid.every(e => e.transferAccountId === null && e.categoryId === null && e.amountCents < 0)).toBe(true);
  expect(first.preview.comparison).toMatchObject({ actualReadyCents: figures.cards.months["2026-12"].toBudget, unexplainedCents: 0 });

  const again = await ledger.upload(file, without);
  expect(again.body).toMatchObject({ withoutPlan: "ledger_in_use", comparison: null, count: 0 });
  expect(again.body.refused).toEqual([]);

  const grown = edited("cards", db => {
    db.run(`INSERT INTO transactions (id, acct, date, amount, tombstone, cleared) SELECT 'new', id, 20261220, -500, 0, 1 FROM accounts WHERE name = 'Bank'`);
  });
  const added = { ...without, accounts: [{ name: "Bank", action: "add", accountId: ledger.entries()[0]!.accountId, balance: "add" },
    ...without.accounts.filter((a: any) => a.name !== "Bank")] };
  expect((await ledger.upload(grown, without)).body.refused).toMatchObject([{ code: "account_exists" }]);
  const more = await ledger.save(grown, added);
  expect(more).toMatchObject({ count: 1, preview: { alreadyImported: first.count } });
  expect((await ledger.list()).map(i => [i.operation, i.count])).toEqual([["import_actual", 1], ["import_actual", first.count]]);
  expect(ledger.db.select().from(schema.budgets).all().length).toBeGreaterThan(0);
});

test("the plan stays out when the month doesn't start on the 1st", async () => {
  const ledger = setup(), file = fixture("late");
  ledger.db.update(schema.settings).set({ salaryDay: 25 }).run();
  const { preview } = await ledger.save(file, await decide(ledger, file));
  expect(preview).toMatchObject({ withoutPlan: "month_start", comparison: null });
  expect(ledger.db.select().from(schema.budgets).all()).toEqual([]);
});

test("entries added to an account the ledger has keep today's balance, and existing categories are used", async () => {
  const ledger = setup(), { db } = ledger, file = fixture("late");
  const id = crypto.randomUUID(), food = crypto.randomUUID();
  db.insert(schema.accounts).values({ id, name: "Everyday", openingBalanceCents: 777 }).run();
  db.insert(schema.categoryGroups).values({ id: "mine", name: "Mine" }).run();
  db.insert(schema.categories).values({ id: food, groupId: "mine", name: "Food" }).run();
  await ledger.save(file, { currency: "INR", accounts: [{ name: "Bank", action: "add", accountId: id, balance: "keep" }],
    categories: [{ name: "Food", categoryId: food }] });
  expect(withBalances(db, db.select().from(schema.accounts).all())).toMatchObject([{ name: "Everyday", balanceCents: 777 }]);
  expect(ledger.entries().filter(e => e.categoryId === food)).toHaveLength(2);
  // Only the categories that entries use, in the file's own groups.
  expect(db.select().from(schema.categoryGroups).all().map(g => g.name).sort()).toEqual(["Income", "Living", "Mine"]);
});

test("what a split leaves over stays in the account as its own entry", async () => {
  const ledger = setup();
  const file = edited("awkward", db => { db.run("UPDATE transactions SET amount = amount - 700 WHERE isParent = 1 AND tombstone = 0"); });
  const { preview } = await ledger.save(file, await decide(ledger, file));
  const bank = figures.awkward.accounts.find(a => a[0] === "Bank")!;
  expect(ledger.entries().filter(e => e.amountCents === -700)).toMatchObject([{ categoryId: null }]);
  expect(preview.accounts.find((a: any) => a.name === "Bank").afterCents).toBe(Number(bank[1]) - 700);
  expect(preview.comparison.unexplainedCents).toBe(0);
});

test("a transfer whose sides differ in amount must be decided, and one whose dates differ takes the day the money left", async () => {
  const ledger = setup();
  const file = edited("cards", db => {
    const legs = db.query<{ id: string; amount: number }, []>("SELECT id, amount FROM transactions WHERE amount > 0 AND transferred_id IS NOT NULL AND tombstone = 0 ORDER BY date").all();
    db.run("UPDATE transactions SET amount = amount + 5 WHERE id = ?", [legs[0]!.id]);
    db.run("UPDATE transactions SET date = date + 3 WHERE id = ?", [legs[1]!.id]);
  });
  const choices = await decide(ledger, file);
  const { body } = await ledger.upload(file, choices);
  expect(body.refused.map((r: any) => r.code)).toEqual(["possible_transfer", "possible_transfer"]);
  const ordinary = body.refused.map((r: any) => r.row), into = body.refused.find((r: any) => r.entry.amountCents > 0).row;
  await ledger.save(file, { ...choices, ordinary, inflows: [{ row: into, kind: "refund", category: "Food" }] });
  const legs = Map.groupBy(ledger.entries().filter(e => e.transferGroupId), e => e.transferGroupId);
  expect(legs.size).toBeGreaterThan(0);
  for (const [a, b] of legs.values()) expect([a!.date, a!.amountCents]).toEqual([b!.date, -b!.amountCents]);
});

test("entries Worthnook can't hold are named and can be left out", async () => {
  const ledger = setup();
  const file = edited("late", db => {
    db.run("UPDATE transactions SET notes = printf('%.*c', 2001, 'x') WHERE amount = -9000");
    db.run("UPDATE transactions SET date = 20260931 WHERE amount = -3000");
  });
  const choices = { currency: "INR", accounts: [make("Bank")] };
  const { body } = await ledger.upload(file, choices);
  expect(body.refused.map((r: any) => [r.code, r.reason]).sort()).toEqual([["bad_row", "Notes can have at most 2000 characters."], ["bad_row", expect.stringContaining("date")]]);
  expect((await ledger.save(file, { ...choices, leaveOut: body.refused.map((r: any) => r.row) })).count).toBe(body.total - 2);
});

test("amounts follow the ledger's currency", async () => {
  const yen = (rows: string) => edited("late", db => { db.run(rows); });
  const upload = async (file: Uint8Array<ArrayBuffer>, currency: string) => (await setup({ currency }).upload(file, { currency, accounts: [make("Bank")] })).body;
  const balance = 182000;
  expect((await upload(fixture("late"), "JPY")).accounts[0].afterCents).toBe(balance / 100);
  expect((await upload(fixture("late"), "KWD")).accounts[0].afterCents).toBe(balance * 10);
  expect(await upload(yen("UPDATE transactions SET amount = amount + 1"), "JPY")).toMatchObject({ code: "amount_out_of_range" });
  const own = "INSERT INTO preferences (id, value) VALUES ('flags.currency', 'true'), ('defaultCurrencyCode', 'JPY')";
  expect((await upload(yen(own), "JPY")).accounts[0].afterCents).toBe(balance);
  expect(await upload(yen(own), "INR")).toMatchObject({ code: "currency_mismatch", error: "This budget is in JPY. Only INR can be imported." });
});

test("two accounts or categories with one name stay apart", async () => {
  const ledger = setup();
  const file = edited("awkward", db => {
    db.run("UPDATE accounts SET name = 'Bank' WHERE offbudget = 0");
    db.run("UPDATE categories SET name = 'Food' WHERE name IN ('Home', 'Saving')");
  });
  const { preview } = await ledger.save(file, await decide(ledger, file));
  expect(preview.fileAccounts.map((a: any) => a.name).sort()).toEqual(["Bank", "Bank (2)"]);
  const { rows } = ledger.history().at(-1)!;
  const names = rows.filter(r => r.table === "categories").map(r => String(r.after!.name));
  expect(new Set(names).size).toBe(names.length);
  expect(names.filter(n => n.includes("Food")).length).toBeGreaterThanOrEqual(3);
});

test("a full budget imports and is undone within the usual limits", async () => {
  const ledger = setup(), before = ledger.dump();
  const file = edited("cards", db => {
    db.run(`INSERT INTO transactions (id, acct, category, date, amount, tombstone, cleared, notes, sort_order) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 24900)
      SELECT 't' || i, (SELECT id FROM accounts ORDER BY id), (SELECT id FROM categories WHERE name = 'Food'), 20170001 + (i % 9) * 10000 + (1 + i % 12) * 100 + i % 28, -100 - i, 0, 1, 'Lunch', i FROM n`);
  });
  const { changeId, count, preview } = await ledger.save(file, await decide(ledger, file));
  expect(count).toBeGreaterThan(24_900);
  expect(preview.comparison.unexplainedCents).toBe(0);
  expect((await ledger.undo(changeId)).status).toBe(200);
  expect(ledger.dump()).toEqual(before);
}, 30_000);

test("an account with only an opening balance comes in, once a person has chosen what it is", async () => {
  const ledger = setup();
  const file = edited("late", db => {
    db.run("INSERT INTO accounts (id, name, offbudget, closed, tombstone, sort_order) VALUES ('quiet', 'Quiet', 0, 0, 0, 1e12)");
    db.run("INSERT INTO transactions (id, acct, date, amount, tombstone, cleared, starting_balance_flag) VALUES ('q', 'quiet', 20260901, 4200, 0, 1, 1)");
  });
  const { body } = await ledger.upload(file, { currency: "INR", accounts: [make("Bank")] });
  expect(body.sourceAccounts).toEqual(["Bank", "Quiet"]);
  expect(body.refused).toMatchObject([{ code: "account_needed" }]);
  await ledger.save(file, await decide(ledger, file));
  expect(ledger.db.select().from(schema.accounts).all().map(a => [a.name, a.openingBalanceCents])).toContainEqual(["Quiet", 4200]);
});

const mine = (ledger: Ledger, name: string, isIncome: boolean) => {
  const id = crypto.randomUUID();
  ledger.db.insert(schema.categoryGroups).values({ id: "group:" + name, name: "Mine " + name, isIncome }).run();
  ledger.db.insert(schema.categories).values({ id, groupId: "group:" + name, name }).run();
  return id;
};

test("a category goes only to one of its own kind, so no planned amount lands on income", async () => {
  const ledger = setup(), file = fixture("late"), pay = mine(ledger, "Pay", true), fun = mine(ledger, "Play", false);
  const refused = async (categories: object[]) => (await ledger.upload(file, await decide(ledger, file, { categories }))).body.refused.map((r: any) => r.code);
  expect(new Set(await refused([{ name: "Food", categoryId: pay }]))).toEqual(new Set(["invalid_category"]));
  expect(new Set(await refused([{ name: "Salary", categoryId: fun }]))).toEqual(new Set(["invalid_category"]));
  expect(new Set(await refused([{ name: "Salary", income: false }]))).toEqual(new Set(["invalid_category"]));
  expect(await refused([{ name: "Food", categoryId: fun }, { name: "Salary", categoryId: pay }])).toEqual([]);
});

test("a refund to a category the file does not have is part of the comparison", async () => {
  const ledger = setup(), file = fixture("inflows"), choices = await decide(ledger, file);
  const inflows = choices.inflows.map((i: any) => ({ ...i, kind: "refund", category: "Brand new" }));
  expect(inflows.length).toBeGreaterThan(0);
  const { comparison } = (await ledger.upload(file, { ...choices, inflows })).body;
  expect(comparison.unexplainedCents).toBe(0);
  expect(comparison.categories).toMatchObject([{ name: "Brand new", actualCents: 0 }]);
  expect(comparison.readyCents - comparison.actualReadyCents).toBe(parts(comparison));
});

test("a transfer without a match that was deleted here does not come up again", async () => {
  const ledger = setup();
  const file = edited("cards", db => { db.run("UPDATE transactions SET amount = amount + 5 WHERE id = (SELECT id FROM transactions WHERE amount > 0 AND transferred_id IS NOT NULL AND tombstone = 0 LIMIT 1)"); });
  const choices = await decide(ledger, file);
  const { refused } = (await ledger.upload(file, choices)).body, ordinary = refused.map((r: any) => r.row);
  const inflows = [{ row: refused.find((r: any) => r.entry.amountCents > 0).row, kind: "refund", category: "Food" }];
  await ledger.save(file, { ...choices, ordinary, inflows });
  const out = refused.find((r: any) => r.entry.amountCents < 0).entry;
  const gone = ledger.entries().filter(e => e.amountCents === out.amountCents && e.date === out.date && !e.transferGroupId && !e.categoryId);
  expect(gone).toHaveLength(1);
  recordCommand(ledger.db, tx => { tx.delete(schema.transactions).where(eq(schema.transactions.id, gone[0]!.id)).run(); });
  const { body } = await ledger.upload(file, choices);
  expect(body.deleted.map((e: any) => e.row)).toEqual([out.row]);
  expect(body.refused).toEqual([]);
});

test("a side of a transfer that comes in alone keeps its own date", async () => {
  const ledger = setup();
  const file = (day: number) => edited("cards", db => {
    db.run("UPDATE transactions SET date = ? WHERE id = (SELECT id FROM transactions WHERE amount < 0 AND transferred_id IS NOT NULL AND tombstone = 0 LIMIT 1)", [day]);
  });
  const bad = file(20260931), choices = await decide(ledger, bad);
  const refused = (await ledger.upload(bad, choices)).body.refused.map((r: any) => r.row);
  expect(refused).toHaveLength(2);
  const out = (await readActual(bad)).entries.findIndex(e => e.date === 20260931) + 1;
  expect((await ledger.upload(bad, { ...choices, leaveOut: [out] })).body.refused.map((r: any) => r.code)).toEqual(["inflow_needs_category"]);

  const early = file(20260802), rows = (await readActual(early)).entries, leg = rows.find(e => e.date === 20260802)!, into = rows.find(e => e.id === leg.otherId)!;
  const from = (await readActual(early)).accounts.find(a => a.id === leg.accountId)!.name;
  const { body } = await ledger.upload(early, { ...choices, accounts: choices.accounts.map((a: any) => a.name === from ? { name: from, action: "skip" } : a) });
  const day = String(into.date);
  expect(body.refused.find((r: any) => r.row === rows.indexOf(into) + 1).entry.date).toBe(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`);
});

test("what a split leaves over has no category, even if its row still names one", async () => {
  const ledger = setup();
  const file = edited("awkward", db => {
    db.run("UPDATE transactions SET amount = amount - 700, category = (SELECT id FROM categories WHERE name = 'Food' AND tombstone = 0) WHERE isParent = 1 AND tombstone = 0");
  });
  const { preview } = await ledger.save(file, await decide(ledger, file));
  expect(ledger.entries().filter(e => e.amountCents === -700)).toMatchObject([{ categoryId: null }]);
  expect(preview.comparison.unexplainedCents).toBe(0);
});

test("a plan with only carry-over switches holds no amounts, and a date from year 1 that is left out does no harm", async () => {
  const ledger = setup();
  const file = edited("late", db => {
    db.run("UPDATE zero_budgets SET amount = 0, carryover = 1");
  });
  expect((await ledger.upload(file, await decide(ledger, file))).body).toMatchObject({ withoutPlan: "none", comparison: null });
  for (const day of [5, 10101, 20269901, -20260101]) {
    const odd = edited("late", db => { db.run("UPDATE transactions SET date = ? WHERE amount = -9000", [day]); });
    const choices = await decide(ledger, odd), { refused } = (await ledger.upload(odd, choices)).body;
    const { status, body } = await ledger.upload(odd, { ...choices, leaveOut: refused.map((r: any) => r.row) });
    expect([day, status, body.comparison?.unexplainedCents]).toEqual([day, 200, 0]);
  }
});
