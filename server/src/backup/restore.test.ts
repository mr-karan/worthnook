import { randomUUID } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, describe, expect, test } from "vitest";

import { configureSqliteConnection } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { createOnlineBackup } from "./online_backup.ts";
import { restoreGeneration } from "./restore.ts";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "worthnook-restore-test-"));
  roots.push(root);
  return root;
}

function seedLedger(path: string): Database {
  const sqlite = new Database(path);
  configureSqliteConnection(sqlite);
  migrate(drizzle(sqlite, { schema }), { migrationsFolder: "./drizzle" });
  const accounts = [
    { id: randomUUID(), name: "Checking", opening: 125_000_00 },
    { id: randomUUID(), name: "Card", opening: -4_321_99 },
  ];
  const insertAccount = sqlite.prepare(
    "INSERT INTO accounts (id, name, opening_balance_cents) VALUES (?, ?, ?)",
  );
  const insertTransaction = sqlite.prepare(
    "INSERT INTO transactions (id, account_id, amount_cents, date) VALUES (?, ?, ?, ?)",
  );
  sqlite.transaction(() => {
    for (const account of accounts) {
      insertAccount.run(account.id, account.name, account.opening);
    }
    const amounts = [-1_250_00, 50_000_00, -99, 2_000_00, -7_777_77];
    amounts.forEach((amount, index) => {
      const account = accounts[index % accounts.length];
      if (!account) throw new Error("unreachable");
      insertTransaction.run(randomUUID(), account.id, amount, `2026-06-0${index + 1}`);
    });
  })();
  return sqlite;
}

interface LedgerFacts {
  integrity: unknown;
  accounts: unknown;
  transactions: unknown;
  openingCents: unknown;
  amountCents: unknown;
  perAccount: unknown;
}

function ledgerFacts(path: string): LedgerFacts {
  const db = new Database(path, { readonly: true });
  const scalar = (sql: string) => db.query(sql).values()[0]?.[0];
  try {
    return {
      integrity: scalar("PRAGMA integrity_check"),
      accounts: scalar("SELECT COUNT(*) FROM accounts"),
      transactions: scalar("SELECT COUNT(*) FROM transactions"),
      openingCents: scalar("SELECT SUM(opening_balance_cents) FROM accounts"),
      amountCents: scalar("SELECT SUM(amount_cents) FROM transactions"),
      perAccount: db
        .query(
          "SELECT account_id, COUNT(*) AS n, SUM(amount_cents) AS cents FROM transactions GROUP BY account_id ORDER BY account_id",
        )
        .all(),
    };
  } finally {
    db.close();
  }
}

/** Leaves the last three commits only in the WAL, copied with autocheckpoint off so closing cannot fold them in. */
async function crashImage(root: string, target: string): Promise<LedgerFacts> {
  const livePath = join(root, "crashed-live.db");
  const live = seedLedger(livePath);
  try {
    live.run("PRAGMA wal_checkpoint(TRUNCATE)");
    live.run("PRAGMA wal_autocheckpoint = 0");
    const accountId = live.query<{ id: string }, []>("SELECT id FROM accounts LIMIT 1").get()?.id ?? null;
    const insert = live.prepare("INSERT INTO transactions (id, account_id, amount_cents, date) VALUES (?, ?, ?, ?)");
    for (const amount of [-111, -222, -333]) insert.run(randomUUID(), accountId, amount, "2026-06-09");
    await copyFile(livePath, target);
    await copyFile(`${livePath}-wal`, `${target}-wal`);
  } finally {
    live.close();
  }
  const facts = await imageFacts(target);
  expect(facts).toMatchObject({ integrity: "ok", transactions: 8 });
  return facts;
}

/** Facts from a copy of `path` and its WAL, so reading never checkpoints or needs the SHM. */
async function imageFacts(path: string): Promise<LedgerFacts> {
  const dir = await mkdtemp(join(tmpdir(), "worthnook-restore-image-"));
  roots.push(dir);
  const copy = join(dir, "image.db");
  await copyFile(path, copy);
  await copyFile(`${path}-wal`, `${copy}-wal`).catch((error: unknown) => {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
  });
  return ledgerFacts(copy);
}

async function preRestoreLeftovers(root: string): Promise<string[]> {
  return (await readdir(root)).filter((name) => name.includes("pre-restore"));
}

async function backUp(root: string, source: string): Promise<string> {
  const outputDir = join(root, "backups");
  const manifest = await createOnlineBackup({ outputDir, databases: [source] });
  return join(outputDir, "generations", manifest.generation);
}

// Whole-ledger copies and checksums can pass the 5 s default under a busy full-suite run.
describe("restore", { timeout: 20_000 }, () => {
  test("pauses every restored token and forgets notification devices, without changing the source", async () => {
    const root = await workspace();
    const source = join(root, "live.db");
    const live = seedLedger(source);
    try {
      live.run("INSERT INTO api_tokens(id,name,token_hash,prefix,scope) VALUES ('1','test','dummy','wnk_','full')");
      live.run("INSERT INTO users(id,name,username,role) VALUES ('u','Asha','asha','owner')");
      live.run("INSERT INTO expense_tokens(id,user_id,name,token_hash,prefix,account_ids,max_amount_cents,created_at) VALUES ('1','u','test','dummy','wnk_add_','[]',1,0)");
      live.run("INSERT INTO apps(id,name,access,token_hash,prefix) VALUES ('1','test','{}','dummy','wnk_app_')");
      const push = { keys: { x: "x", y: "y", d: "d" }, devices: [{ endpoint: "https://web.push.apple.com/1" }] };
      live.run("INSERT INTO server_settings(name,value) VALUES ('push',?)", [JSON.stringify(push)]);
      const to = join(root, "copy.db");
      await restoreGeneration({ from: await backUp(root, source), to, force: false });
      const copy = new Database(to, { readonly: true });
      try {
        for (const table of ["api_tokens", "expense_tokens", "apps"]) {
          expect(copy.query(`SELECT paused FROM ${table}`).get()).toEqual({ paused: 1 });
          expect(live.query(`SELECT paused FROM ${table}`).get()).toEqual({ paused: 0 });
        }
        const ids = ["api_tokens", "expense_tokens", "apps"].map(table => live.query<{ id: string }, []>(`SELECT id FROM ${table}`).get()!.id);
        expect(JSON.parse(copy.query<{ value: string }, []>("SELECT value FROM server_settings WHERE name='restored'").get()!.value)).toEqual({ paused: ids });
        const saved = (database: Database) => JSON.parse(database.query<{ value: string }, []>("SELECT value FROM server_settings WHERE name='push'").get()!.value);
        expect(saved(copy)).toEqual({ ...push, devices: [] });
        expect(saved(live)).toEqual(push);
      } finally { copy.close(); }
    } finally { live.close(); }
  });

  test("a backed-up ledger restores to a new path with the same rows and money", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    const live = seedLedger(source);
    try {
      const generationDir = await backUp(root, source);
      const target = join(root, "restored.db");
      const result = await restoreGeneration({ from: generationDir, to: target, force: false });

      expect(result.database).toBe("worthnook.db");
      const restored = ledgerFacts(target);
      expect(restored).toEqual(ledgerFacts(source));
      expect(restored).toMatchObject({
        integrity: "ok",
        accounts: 2,
        transactions: 5,
        openingCents: 125_000_00 - 4_321_99,
        amountCents: -1_250_00 + 50_000_00 - 99 + 2_000_00 - 7_777_77,
      });
      expect((await stat(target)).mode & 0o777).toBe(0o600);
      expect(await readdir(root)).toEqual(
        expect.not.arrayContaining([expect.stringContaining(".tmp")]),
      );
    } finally {
      live.close();
    }
  });

  test("refuses an existing database unless forced, and a forced restore drops old sidecars", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const generationDir = await backUp(root, source);
    const target = join(root, "target.db");
    await writeFile(target, "existing ledger");

    await expect(
      restoreGeneration({ from: generationDir, to: target, force: false }),
    ).rejects.toThrow("already exists; pass --force");
    expect(await readFile(target, "utf8")).toBe("existing ledger");

    await writeFile(`${target}-wal`, "stale wal");
    await writeFile(`${target}-shm`, "stale shm");
    await restoreGeneration({ from: generationDir, to: target, force: true });
    await expect(stat(`${target}-wal`)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(`${target}-shm`)).rejects.toMatchObject({ code: "ENOENT" });
    expect(ledgerFacts(target)).toMatchObject({ integrity: "ok", transactions: 5 });
  });

  test("a restore refuses while a server process holds the ledger, and works after it is killed", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const from = await backUp(root, source);
    const before = await readFile(source);
    // Another process, because that is what the lock has to work between.
    const server = Bun.spawn([process.execPath, "-e", `
      const { holdLedger } = await import(${JSON.stringify(join(import.meta.dirname, "running.ts"))});
      globalThis.held = holdLedger(${JSON.stringify(source)});
      console.log("held");
      setInterval(() => {}, 1000);
    `], { stdout: "pipe" });
    try {
      await server.stdout.getReader().read();
      await expect(restoreGeneration({ from, to: source, force: true })).rejects.toThrow("Worthnook is running. Stop it first");
      expect(await readFile(source)).toEqual(before);
    } finally {
      server.kill("SIGKILL");
      await server.exited;
    }
    await restoreGeneration({ from, to: source, force: true });
    expect(ledgerFacts(source)).toMatchObject({ integrity: "ok", transactions: 5 });
  });

  test("a forced restore refuses a sidecar that is a directory and changes nothing", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const generationDir = await backUp(root, source);
    const target = join(root, "target.db");
    const old = await crashImage(root, target);
    await mkdir(`${target}-shm`);
    await writeFile(join(`${target}-shm`, "keep"), "x");

    await expect(
      restoreGeneration({ from: generationDir, to: target, force: true }),
    ).rejects.toThrow(`${target}-shm is not a regular file`);
    expect(await imageFacts(target)).toEqual(old);
    expect(await readFile(join(`${target}-shm`, "keep"), "utf8")).toBe("x");
    expect(await preRestoreLeftovers(root)).toEqual([]);
    expect(await readdir(root)).toEqual(expect.not.arrayContaining([expect.stringContaining(".tmp")]));
  });

  test("a forced restore refuses a --to that is a directory and leaves it untouched", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const generationDir = await backUp(root, source);
    const target = join(root, "data");
    await mkdir(target);
    await writeFile(join(target, "unrelated.txt"), "keep me");

    await expect(
      restoreGeneration({ from: generationDir, to: target, force: true }),
    ).rejects.toThrow(`${target} is not a regular file`);
    expect(await readdir(target)).toEqual(["unrelated.txt"]);
    expect(await readFile(join(target, "unrelated.txt"), "utf8")).toBe("keep me");
    expect(await preRestoreLeftovers(root)).toEqual([]);
  });

  test("a forced restore refuses a database path that is a symlink", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const generationDir = await backUp(root, source);
    const elsewhere = join(root, "elsewhere.db");
    await writeFile(elsewhere, "not yours");
    const target = join(root, "target.db");
    await symlink(elsewhere, target);

    await expect(
      restoreGeneration({ from: generationDir, to: target, force: true }),
    ).rejects.toThrow(`${target} is not a regular file`);
    expect((await lstat(target)).isSymbolicLink()).toBe(true);
    expect(await readFile(elsewhere, "utf8")).toBe("not yours");
  });

  test.each([
    ["moving the old WAL aside", (from: string) => from.endsWith("target.db-wal")],
    ["landing the restored file", (from: string) => from.endsWith(".tmp")],
  ])("a failure while %s puts the old ledger back whole", async (_step, failsOn) => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const generationDir = await backUp(root, source);
    const target = join(root, "target.db");
    const old = await crashImage(root, target);
    await writeFile(`${target}-shm`, "old shm");
    const before = await Promise.all([target, `${target}-wal`, `${target}-shm`].map((path) => readFile(path)));

    const failingRename = async (from: string, to: string) => {
      if (failsOn(from)) throw new Error("injected rename failure");
      await rename(from, to);
    };
    await expect(
      restoreGeneration({ from: generationDir, to: target, force: true }, { rename: failingRename }),
    ).rejects.toThrow("injected rename failure");

    const after = await Promise.all([target, `${target}-wal`, `${target}-shm`].map((path) => readFile(path)));
    expect(after).toEqual(before);
    expect(await imageFacts(target)).toEqual(old);
    expect(await preRestoreLeftovers(root)).toEqual([]);
    expect(await readdir(root)).toEqual(expect.not.arrayContaining([expect.stringContaining(".tmp")]));
  });

  test("refuses a leftover sidecar without --force", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const generationDir = await backUp(root, source);
    const target = join(root, "target.db");
    await writeFile(`${target}-wal`, "orphan wal");

    await expect(
      restoreGeneration({ from: generationDir, to: target, force: false }),
    ).rejects.toThrow(`${target}-wal already exists`);
    await expect(stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("a snapshot that does not match its manifest writes nothing", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const generationDir = await backUp(root, source);
    const snapshotPath = join(generationDir, "worthnook.db");
    const snapshot = await readFile(snapshotPath);
    snapshot[snapshot.byteLength - 1] = (snapshot[snapshot.byteLength - 1] ?? 0) ^ 0xff;
    await writeFile(snapshotPath, snapshot);
    const restoreDir = join(root, "restore");
    await mkdir(restoreDir);

    await expect(
      restoreGeneration({ from: generationDir, to: join(restoreDir, "restored.db"), force: false }),
    ).rejects.toThrow("does not match the manifest");
    expect(await readdir(restoreDir)).toEqual([]);
  });

  test("a manifest that names a path outside its generation is refused", async () => {
    const root = await workspace();
    const source = join(root, "worthnook.db");
    seedLedger(source).close();
    const generationDir = await backUp(root, source);
    const manifestPath = join(generationDir, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      databases: Array<{ destination: string }>;
    };
    const entry = manifest.databases[0];
    if (!entry) throw new Error("manifest has no entry");
    entry.destination = "../../../worthnook.db";
    await writeFile(manifestPath, JSON.stringify(manifest));

    await expect(
      restoreGeneration({ from: generationDir, to: join(root, "restored.db"), force: false }),
    ).rejects.toThrow("names an invalid snapshot file");
    await expect(stat(join(root, "restored.db"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
