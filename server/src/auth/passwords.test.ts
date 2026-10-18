import { eq } from "drizzle-orm";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { configureSqliteConnection } from "../db/index.ts";
import * as tables from "../db/schema.ts";
import { DEV_LOGIN_LINE, DEV_PASSWORD, ensureDevUsers, isThrowawayDatabase } from "./dev_passwords.ts";
import { anyUserCanLogIn, hashPassword, passwordProblem, verifyPassword } from "./passwords.ts";
import { loadOrCreateSessionSecret } from "./secret.ts";
import { insertUsers, testWebAuth } from "./test_users.ts";
import { assertUsernameAvailable, createLogin, findIdentityRole, findUser, listUsers, renameUser, setUserPassword, type LoginDraft } from "./users.ts";
import { usernameProblem } from "./usernames.ts";

const PASSWORD = "correct horse battery";

const ADD = { role: "admin", precondition: "any_install" } as const;

async function addLogin(db: ReturnType<typeof database>, draft: Omit<LoginDraft, "password">) {
  const result = await createLogin(db, { ...draft, password: PASSWORD }, ADD);
  if (result.kind !== "created") throw new Error(`createLogin refused ${draft.username}: ${result.kind}`);
  return result.user;
}

function database(path = ":memory:") {
  const sqlite = new Database(path);
  configureSqliteConnection(sqlite);
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

test("passwords hash as argon2id at or above OWASP's minimum and verify", async () => {
  const stored = await hashPassword(PASSWORD);
  expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  expect(await verifyPassword({ hash: stored, password: PASSWORD })).toBe(true);
  expect(await verifyPassword({ hash: stored, password: `${PASSWORD}!` })).toBe(false);
});

test("a hash @node-rs/argon2 wrote before the move to Bun still verifies", async () => {
  // Written by @node-rs/argon2 2.2.1 with the old options.
  const stored = "$argon2id$v=19$m=19456,t=2,p=1$L9lKXyqpnq8YpESBl/FVLw$3wcNXybUOScgeYacFOuUOhyvwl6FAvKT96WqohiuIWc";
  expect(await verifyPassword({ hash: stored, password: PASSWORD })).toBe(true);
  expect(await verifyPassword({ hash: stored, password: `${PASSWORD}!` })).toBe(false);
});

test("a password needs 8 to 128 characters", () => {
  expect(passwordProblem("x".repeat(7))).toBe("Use at least 8 characters.");
  expect(passwordProblem("x".repeat(129))).toBe("Use at most 128 characters.");
  expect(passwordProblem("x".repeat(8))).toBeUndefined();
  expect(passwordProblem(DEV_PASSWORD)).toBeUndefined();
  expect(passwordProblem("x".repeat(128))).toBeUndefined();
  expect(passwordProblem(PASSWORD)).toBeUndefined();
});

test("a login needs a password", async () => {
  const db = database();
  const web = testWebAuth(db);
  insertUsers(db);
  expect(anyUserCanLogIn(db)).toBe(false);
  await setUserPassword(web, db, "p1", PASSWORD);
  expect(anyUserCanLogIn(db)).toBe(true);
});

test("createLogin and the username plugin both enforce 3 to 32 of a-z, 0-9, dot, underscore and hyphen, stored lowercase", async () => {
  const db = database();
  const web = testWebAuth(db);
  expect(usernameProblem("ab")).toBe("A username needs at least 3 characters.");
  expect(usernameProblem("a".repeat(33))).toBe("A username has at most 32 characters.");
  for (const bad of ["ab", "a".repeat(33), "has space", "ro@han", "rōhan", "a/b", "tab\tname"]) {
    expect(usernameProblem(bad), bad).toBeDefined();
    expect(await createLogin(db, { username: bad, name: "Bad", password: PASSWORD }, ADD), bad).toMatchObject({ kind: "invalid", field: "username" });
    await expect(assertUsernameAvailable(web, bad), bad).rejects.toThrow();
  }
  expect(listUsers(db)).toEqual([]);
  const user = await addLogin(db, { username: "Rohan.K_1-x", name: "Rohan" });
  expect(findUser(db, user.id)).toEqual({ id: user.id, name: "Rohan", username: "rohan.k_1-x" });
});

test("a username another user holds is refused, in any letter case, on add and on rename", async () => {
  const db = database();
  const web = testWebAuth(db);
  const rohan = await addLogin(db, { username: "rohan", name: "Rohan" });
  const ananya = await addLogin(db, { username: "ananya", name: "Ananya" });
  await expect(assertUsernameAvailable(web, "ROHAN")).rejects.toThrow('Another user already has the username "rohan".');
  expect(await createLogin(db, { username: "ROHAN", name: "Copy", password: PASSWORD }, ADD)).toEqual({ kind: "username_taken", username: "rohan" });
  await expect(renameUser(web, ananya.id, { username: "Rohan" })).rejects.toThrow();
  await renameUser(web, rohan.id, { username: "rohan2", name: "Rohan K" });
  expect(findUser(db, rohan.id)).toEqual({ id: rohan.id, name: "Rohan K", username: "rohan2" });
  expect(findUser(db, ananya.id)?.username).toBe("ananya");
});

test("dev passwords go only on a ledger under data/dev/ or the temp directory", () => {
  const devDir = mkdtempSync(join(tmpdir(), "worthnook-dev-"));
  expect(isThrowawayDatabase(join(devDir, "worthnook.db"), "/nonexistent/data/dev")).toBe(true);
  expect(isThrowawayDatabase("/srv/data/dev/worthnook.db", "/srv/data/dev")).toBe(true);
  expect(isThrowawayDatabase("/srv/data/worthnook.db", "/srv/data/dev")).toBe(false);
  expect(isThrowawayDatabase("/srv/data/dev-copy/worthnook.db", "/srv/data/dev")).toBe(false);
  expect(isThrowawayDatabase("/srv/data/dev/../worthnook.db", "/srv/data/dev")).toBe(false);
});

test("a symlinked dev ledger is refused, wherever it points", () => {
  const devDir = mkdtempSync(join(tmpdir(), "worthnook-dev-"));
  const realDir = mkdtempSync(join(process.cwd(), ".worthnook-real-ledger-"));
  try {
    const realLedger = join(realDir, "ledger.db");
    writeFileSync(realLedger, "");
    symlinkSync(realLedger, join(devDir, "worthnook.db"));
    expect(isThrowawayDatabase(join(devDir, "worthnook.db"), devDir)).toBe(false);

    writeFileSync(join(devDir, "inner.db"), "");
    symlinkSync(join(devDir, "inner.db"), join(devDir, "alias.db"));
    expect(isThrowawayDatabase(join(devDir, "alias.db"), devDir)).toBe(false);
    symlinkSync(join(devDir, "missing.db"), join(devDir, "dangling.db"));
    expect(isThrowawayDatabase(join(devDir, "dangling.db"), devDir)).toBe(false);

    expect(isThrowawayDatabase(join(devDir, "inner.db"), devDir)).toBe(true);
  } finally {
    rmSync(realDir, { recursive: true, force: true });
  }
});

test("the dev users are dev (Dev) and dev2 (Dev 2), made once, with the dev password only when asked", async () => {
  const db = database();
  const web = testWebAuth(db);
  const users = await ensureDevUsers(web, db, { kind: "passwordless" });
  expect(users.map(({ name, username }) => ({ name, username }))).toEqual([
    { name: "Dev", username: "dev" },
    { name: "Dev 2", username: "dev2" },
  ]);
  expect(db.select().from(tables.authAccounts).all()).toHaveLength(0);
  expect(users.map((user) => findIdentityRole(db, user.id))).toEqual(["admin", "admin"]);
  const passwordlessAgain = await ensureDevUsers(web, db, { kind: "passwordless" });
  expect(passwordlessAgain.map((user) => user.id)).toEqual(users.map((user) => user.id));
  expect(db.select().from(tables.authAccounts).all()).toHaveLength(0);
  // A reseed finds the same users and restores fixture names an older seed overwrote.
  db.update(tables.authUsers).set({ name: "Rohan" }).where(eq(tables.authUsers.username, "dev")).run();
  const again = await ensureDevUsers(web, db, { kind: "dev_password", devDir: join(tmpdir(), "worthnook-dev") });
  expect(again.map((user) => user.id)).toEqual(users.map((user) => user.id));
  expect(db.select({ name: tables.authUsers.name }).from(tables.authUsers).all().map((row) => row.name).sort()).toEqual(["Dev", "Dev 2"]);
  const hashes = db.select().from(tables.authAccounts).all();
  expect(hashes).toHaveLength(2);
  for (const row of hashes) expect(await verifyPassword({ hash: row.password ?? "", password: DEV_PASSWORD })).toBe(true);
  expect(DEV_LOGIN_LINE).toBe("Log in as dev or dev2, password devpassword");

  const fresh = database();
  const created = await ensureDevUsers(testWebAuth(fresh), fresh, { kind: "dev_password", devDir: join(tmpdir(), "worthnook-dev") });
  expect(created.map((user) => findIdentityRole(fresh, user.id))).toEqual(["admin", "admin"]);
  const freshHashes = fresh.select().from(tables.authAccounts).all();
  expect(freshHashes.map((row) => row.userId).sort()).toEqual(created.map((user) => user.id).sort());
  for (const row of freshHashes) expect(await verifyPassword({ hash: row.password ?? "", password: DEV_PASSWORD })).toBe(true);
});

test("dev password provisioning refuses a file outside dev and temp before any mutation", async () => {
  const directory = mkdtempSync(join(process.cwd(), ".worthnook-fixture-refusal-"));
  const path = join(directory, "ledger.db");
  const db = database(path);
  try {
    const web = testWebAuth(db);
    const credentials = { kind: "dev_password", devDir: join(tmpdir(), "worthnook-dev") } as const;
    const refusal = `Refusing the dev password: ${db.$client.filename} is not a throwaway ledger.`;
    await expect(ensureDevUsers(web, db, credentials)).rejects.toThrow(refusal);
    expect(listUsers(db)).toEqual([]);
    expect(db.select().from(tables.authAccounts).all()).toEqual([]);

    insertUsers(db, [{ id: "fixture", name: "Old name", username: "dev" }]);
    await expect(ensureDevUsers(web, db, credentials)).rejects.toThrow(refusal);
    expect(listUsers(db)).toEqual([{ id: "fixture", name: "Old name", username: "dev" }]);
    expect(db.select().from(tables.authAccounts).all()).toEqual([]);
  } finally {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("dev password provisioning refuses a symlink database before any mutation", async () => {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-fixture-symlink-"));
  const path = join(directory, "ledger.db");
  const target = database(path);
  target.$client.close();
  const alias = join(directory, "alias.db");
  symlinkSync(path, alias);
  const db = database(alias);
  try {
    insertUsers(db, [{ id: "fixture", name: "Old name", username: "dev" }]);
    await expect(ensureDevUsers(testWebAuth(db), db, { kind: "dev_password", devDir: directory })).rejects.toThrow(
      `Refusing the dev password: ${db.$client.filename} is not a throwaway ledger.`,
    );
    expect(listUsers(db)).toEqual([{ id: "fixture", name: "Old name", username: "dev" }]);
    expect(db.select().from(tables.authAccounts).all()).toEqual([]);
  } finally {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("dev password provisioning accepts a temp database and keeps ids on reseed", async () => {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-fixture-passwords-"));
  const db = database(join(directory, "ledger.db"));
  try {
    const web = testWebAuth(db);
    const credentials = { kind: "dev_password", devDir: join(process.cwd(), "data/dev") } as const;
    const users = await ensureDevUsers(web, db, credentials);
    const again = await ensureDevUsers(web, db, credentials);
    expect(again.map((user) => user.id)).toEqual(users.map((user) => user.id));
    expect(users.map((user) => findIdentityRole(db, user.id))).toEqual(["admin", "admin"]);
    const passwords = db.select().from(tables.authAccounts).all();
    expect(passwords).toHaveLength(2);
    for (const row of passwords) expect(await verifyPassword({ hash: row.password ?? "", password: DEV_PASSWORD })).toBe(true);
  } finally {
    db.$client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the seed refuses --dev-passwords on a ledger outside data/dev/ and the temp directory", () => {
  const realDir = mkdtempSync(join(process.cwd(), ".worthnook-real-ledger-"));
  try {
    const result = spawnSync(process.execPath, ["scripts/seed-demo.ts", "--dev-passwords"], {
      env: { ...process.env, WORTHNOOK_DATA_DIR: realDir, WORTHNOOK_DB_PATH: join(realDir, "ledger.db") },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Refusing --dev-passwords");
    expect(existsSync(join(realDir, "ledger.db"))).toBe(false);
  } finally {
    rmSync(realDir, { recursive: true, force: true });
  }
});

test("the session secret is created once with owner-only permissions", () => {
  const dir = mkdtempSync(join(tmpdir(), "worthnook-secret-"));
  const first = loadOrCreateSessionSecret(dir);
  expect(first.length).toBeGreaterThanOrEqual(32);
  expect(loadOrCreateSessionSecret(dir)).toBe(first);
  expect(statSync(join(dir, "session-secret")).mode & 0o777).toBe(0o600);
});
