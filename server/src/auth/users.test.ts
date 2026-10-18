import { Database } from "bun:sqlite";
import { eq } from "drizzle-orm";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import * as schema from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { configureSqliteConnection } from "../db/index.ts";
import { verifyPassword } from "./passwords.ts";
import { insertUsers } from "./test_users.ts";
import {
  createLogin,
  findIdentityRole,
  listUsers,
} from "./users.ts";

const FIXTURE_PASSWORD = "correct horse battery";

const serverDir = resolve(import.meta.dirname, "../..");
const migrations = join(serverDir, "drizzle");

function memoryLedger() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: migrations });
  return { sqlite, db };
}

function openLedger(path: string) {
  const sqlite = new Database(path);
  configureSqliteConnection(sqlite);
  return { sqlite, db: drizzle(sqlite, { schema }) };
}

function loginRows(sqlite: Database) {
  return sqlite.query(`SELECT (SELECT count(*) FROM auth_users) AS users, (SELECT count(*) FROM auth_accounts) AS passwords,
    (SELECT group_concat(role) FROM auth_users) AS roles`).get();
}


test("createLogin stores the role it is given, and existing users default to admins", async () => {
  const { db } = memoryLedger();
  const admin = await createLogin(db, { username: "Rohan", name: " Rohan K ", password: FIXTURE_PASSWORD }, { role: "admin", precondition: "any_install" });
  const member = await createLogin(db, { username: "ananya", name: "Ananya", password: FIXTURE_PASSWORD }, { role: "member", precondition: "any_install" });
  if (admin.kind !== "created" || member.kind !== "created") throw new Error(`createLogin refused: ${admin.kind}, ${member.kind}`);
  expect(admin.user).toEqual({ id: expect.stringMatching(/^[A-Za-z0-9]{32}$/), name: "Rohan K", username: "rohan" });
  expect(findIdentityRole(db, admin.user.id)).toBe("admin");
  expect(findIdentityRole(db, member.user.id)).toBe("member");

  insertUsers(db, [{ id: "p1", name: "Person 1" }]);
  expect(findIdentityRole(db, "p1")).toBe("admin");
  expect(findIdentityRole(db, "nobody")).toBeUndefined();

  expect(listUsers(db).find((user) => user.id === member.user.id)).toEqual({ id: member.user.id, name: "Ananya", username: "ananya" });
  const password = db.select().from(schema.authAccounts).where(eq(schema.authAccounts.userId, member.user.id)).get();
  expect(password).toMatchObject({ accountId: member.user.id, providerId: "credential" });
  expect(await verifyPassword({ hash: password?.password ?? "", password: FIXTURE_PASSWORD })).toBe(true);
});

test("createLogin refuses a bad field or a taken username and writes nothing", async () => {
  const { sqlite, db } = memoryLedger();
  const add = (username: string, name: string, password: string) =>
    createLogin(db, { username, name, password }, { role: "admin", precondition: "any_install" });
  expect(await add("ab", "A", FIXTURE_PASSWORD)).toEqual({ kind: "invalid", field: "username", problem: "A username needs at least 3 characters." });
  expect(await add("has space", "A", FIXTURE_PASSWORD)).toEqual({
    kind: "invalid", field: "username", problem: "A username uses only a to z, 0 to 9, dot, underscore and hyphen.",
  });
  expect(await add("rohan", "   ", FIXTURE_PASSWORD)).toEqual({ kind: "invalid", field: "name", problem: "A name needs at least one character." });
  expect(await add("rohan", "Rohan", "short")).toEqual({ kind: "invalid", field: "password", problem: "Use at least 8 characters." });
  expect(loginRows(sqlite)).toEqual({ users: 0, passwords: 0, roles: null });

  expect((await add("rohan", "Rohan", FIXTURE_PASSWORD)).kind).toBe("created");
  expect(await add("ROHAN", "Copy", FIXTURE_PASSWORD)).toEqual({ kind: "username_taken", username: "rohan" });
  expect(loginRows(sqlite)).toEqual({ users: 1, passwords: 1, roles: "admin" });
});

test("install_unclaimed passes only while the install has no user", async () => {
  const claim = { role: "admin", precondition: "install_unclaimed" } as const;
  const { sqlite, db } = memoryLedger();
  expect((await createLogin(db, { username: "rohan", name: "Rohan", password: FIXTURE_PASSWORD }, claim)).kind).toBe("created");
  expect(await createLogin(db, { username: "ananya", name: "Ananya", password: FIXTURE_PASSWORD }, claim)).toEqual({ kind: "install_claimed" });
  expect((await createLogin(db, { username: "ananya", name: "Ananya", password: FIXTURE_PASSWORD }, { role: "member", precondition: "any_install" })).kind).toBe("created");
  expect(loginRows(sqlite)).toEqual({ users: 2, passwords: 2, roles: "admin,member" });
});

test("a failure after the user row is written leaves neither the user nor its password", async () => {
  const { sqlite, db } = memoryLedger();
  sqlite.run("CREATE TRIGGER refuse_password BEFORE INSERT ON auth_accounts BEGIN SELECT RAISE(ABORT, 'injected password failure'); END");
  const claim = { role: "admin", precondition: "install_unclaimed" } as const;
  const failed = await createLogin(db, { username: "rohan", name: "Rohan", password: FIXTURE_PASSWORD }, claim).then(
    () => undefined,
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  expect(failed).toBe("injected password failure");
  expect(loginRows(sqlite)).toEqual({ users: 0, passwords: 0, roles: null });

  sqlite.run("DROP TRIGGER refuse_password");
  expect((await createLogin(db, { username: "rohan", name: "Rohan", password: FIXTURE_PASSWORD }, claim)).kind).toBe("created");
  expect(loginRows(sqlite)).toEqual({ users: 1, passwords: 1, roles: "admin" });
});

test("concurrent claims over two connections to one file make exactly one admin", async () => {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-claim-race-"));
  try {
    const path = join(directory, "ledger.sqlite");
    const first = openLedger(path);
    migrate(first.db, { migrationsFolder: migrations });
    const second = openLedger(path);
    const results = await Promise.all(["rohan", "ananya", "sam", "priya"].map((username, index) =>
      createLogin(index % 2 === 0 ? first.db : second.db, { username, name: username, password: FIXTURE_PASSWORD }, { role: "admin", precondition: "install_unclaimed" })));
    expect(results.map((result) => result.kind).sort()).toEqual(["created", "install_claimed", "install_claimed", "install_claimed"]);
    expect(loginRows(first.sqlite)).toEqual({ users: 1, passwords: 1, roles: "admin" });
    first.sqlite.close();
    second.sqlite.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function startClaim(path: string, username: string) {
  const script = `
    const { Database } = await import("bun:sqlite");
    const { drizzle } = await import("drizzle-orm/bun-sqlite");
    const { configureSqliteConnection } = await import(${JSON.stringify(join(serverDir, "src/db/index.ts"))});
    const schema = await import(${JSON.stringify(join(serverDir, "src/db/schema.ts"))});
    const { createLogin } = await import(${JSON.stringify(join(serverDir, "src/auth/users.ts"))});
    const sqlite = new Database(process.env.CLAIM_DB);
    configureSqliteConnection(sqlite);
    const db = drizzle(sqlite, { schema });
    const pending = createLogin(db, { username: process.env.CLAIM_USERNAME, name: "Claimant", password: process.env.CLAIM_PASSWORD }, { role: "admin", precondition: "install_unclaimed" });
    console.log("checked");
    console.log((await pending).kind);
  `;
  const child = spawn(process.execPath, ["-e", script], {
    cwd: serverDir,
    env: { ...process.env, CLAIM_DB: path, CLAIM_USERNAME: username, CLAIM_PASSWORD: FIXTURE_PASSWORD },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 20_000,
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const checked = Promise.withResolvers<void>();
  const result = Promise.withResolvers<string>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line === "checked") checked.resolve();
    else result.resolve(line);
  });
  child.once("exit", (code) => {
    const failure = new Error(`Claim process exited ${code}: ${stderr}`);
    checked.reject(failure);
    result.reject(failure);
  });
  return { checked: checked.promise, result: result.promise, stop: () => child.kill() };
}

test("two processes claiming one install leave exactly one login", async () => {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-claim-processes-"));
  const path = join(directory, "ledger.sqlite");
  const holder = openLedger(path);
  const claims: ReturnType<typeof startClaim>[] = [];
  try {
    migrate(holder.db, { migrationsFolder: migrations });
    holder.sqlite.run("BEGIN IMMEDIATE");
    claims.push(startClaim(path, "rohan"), startClaim(path, "ananya"));
    await Promise.all(claims.map((claim) => claim.checked));
    holder.sqlite.run("ROLLBACK");
    const kinds = await Promise.all(claims.map((claim) => claim.result));
    expect(kinds.sort()).toEqual(["created", "install_claimed"]);
    expect(loginRows(holder.sqlite)).toEqual({ users: 1, passwords: 1, roles: "admin" });
  } finally {
    for (const claim of claims) claim.stop();
    holder.sqlite.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
