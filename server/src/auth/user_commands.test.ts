import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig, WebSessionPolicy } from "../config.ts";
import { configureSqliteConnection } from "../db/index.ts";
import * as tables from "../db/schema.ts";
import { loadOrCreateSessionSecret } from "./secret.ts";
import { insertUsers } from "./test_users.ts";
import {
  applyKeys,
  pipedPassword,
  userAddArgs,
  userKeyArgs,
  userKeyRevokeArgs,
  userKeysArgs,
  userListArgs,
  userPasswdArgs,
  userRenameArgs,
} from "./user_commands.ts";
import { createWebAuth } from "./sessions.ts";
import { createLogin, findIdentityRole, findUser, findUserByUsername } from "./users.ts";

const PASSWORD = "correct horse battery";
const ORIGIN = "http://localhost:5173";
const POLICY: WebSessionPolicy = { trustedOrigins: [ORIGIN], secureCookies: false };

async function addLogin(db: Parameters<typeof createLogin>[0], username: string, name: string) {
  const result = await createLogin(db, { username, name, password: PASSWORD }, { role: "admin", precondition: "any_install" });
  if (result.kind !== "created") throw new Error(`createLogin refused ${username}: ${result.kind}`);
  return result.user;
}

test("the user commands take only their named flags", () => {
  expect(userAddArgs(["--username", "rohan", "--name", " Rohan K "])).toEqual({ username: "rohan", name: "Rohan K", source: "prompt" });
  expect(userAddArgs(["--username", "rohan", "--name", "R", "--password-stdin"])).toMatchObject({ source: "stdin" });
  expect(() => userAddArgs(["--username", "rohan"])).toThrow("Usage");
  expect(() => userAddArgs(["--username", "rohan", "--name", "R", "--password", PASSWORD])).toThrow();
  expect(() => userAddArgs(["--username", "rohan", "--name", "R", PASSWORD])).toThrow();

  expect(userPasswdArgs(["--username", "rohan"])).toEqual({ username: "rohan", source: "prompt" });
  expect(userPasswdArgs(["--username", "rohan", "--password-stdin"])).toEqual({ username: "rohan", source: "stdin" });
  expect(() => userPasswdArgs([])).toThrow("Usage");
  expect(() => userPasswdArgs(["--id", "p1"])).toThrow();
  expect(() => userPasswdArgs(["--username", "rohan", "--password-stdin", "--password-stdin"])).toThrow("once");
  expect(() => userPasswdArgs(["--username", "rohan", "--password", PASSWORD])).toThrow();
  expect(() => userPasswdArgs(["--username", "rohan", "--password-stdin", PASSWORD])).toThrow();

  expect(userRenameArgs(["--username", "rohan", "--to", "rk"])).toEqual({ username: "rohan", to: "rk", name: undefined });
  expect(() => userRenameArgs(["--id", "p1", "--to", "rk"])).toThrow();
  expect(userRenameArgs(["--username", "rohan", "--name", "Rohan K"])).toEqual({ username: "rohan", to: undefined, name: "Rohan K" });
  expect(() => userRenameArgs(["--username", "rohan"])).toThrow("Usage");

  expect(userKeyArgs(["--username", "rohan", "--name", "phone", "--scopes", "read, write", "--expires-days", "30"])).toEqual({
    username: "rohan", name: "phone", scopes: ["read", "write"], expiresInDays: 30,
  });
  expect(() => userKeyArgs(["--username", "rohan", "--name", "phone"])).toThrow("Usage");
  expect(userKeysArgs(["--username", "rohan"])).toBe("rohan");
  expect(() => userKeysArgs(["--id", "p1"])).toThrow();
  expect(userKeyRevokeArgs(["--id", "k1"])).toEqual({ keyId: "k1" });
  expect(() => userKeyRevokeArgs(["--username", "rohan"])).toThrow();

  expect(() => userListArgs([])).not.toThrow();
  expect(() => userListArgs(["--all"])).toThrow("Usage");
});

test("a piped password is one line with at most one trailing newline", () => {
  expect(pipedPassword(`${PASSWORD}\n`)).toBe(PASSWORD);
  expect(pipedPassword(`${PASSWORD}\r\n`)).toBe(PASSWORD);
  expect(pipedPassword(PASSWORD)).toBe(PASSWORD);
  expect(pipedPassword(`${PASSWORD}\n\n`)).toBeUndefined();
  expect(pipedPassword(`${PASSWORD}\n${PASSWORD}\n`)).toBeUndefined();
});

test("typed keys build the line, honour backspace and cancel on Ctrl-C", () => {
  expect(applyKeys("", "abc")).toEqual({ kind: "typing", value: "abc" });
  expect(applyKeys("abc", "\u007fd\r")).toEqual({ kind: "done", value: "abd" });
  expect(applyKeys("abc", "\u001b[A")).toEqual({ kind: "typing", value: "abc" });
  expect(applyKeys("abc", "\u0003")).toEqual({ kind: "cancelled" });
  expect(applyKeys("", "\u0004")).toEqual({ kind: "cancelled" });
});

/** A temp-directory ledger as the server leaves it after first start; `run` starts a user command with stdin a pipe, like SSH without a terminal. */
function host() {
  const dir = mkdtempSync(join(tmpdir(), "worthnook-users-"));
  const path = join(dir, "test.db");
  const sqlite = new Database(path);
  configureSqliteConnection(sqlite);
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  const web = createWebAuth({ db, policy: POLICY, secret: loadOrCreateSessionSecret(dir) });
  const config = {
    version: "test", revision: "test", timezone: "UTC", defaultCurrency: "INR", currencyMinorDigits: 2,
    requireAuth: true, trustProxy: true, webSession: POLICY,
    ai: { enabled: false }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 },
  } as AppConfig;
  const app = createApp({ db, config, web });
  const env = { ...process.env, WORTHNOOK_DATA_DIR: dir, WORTHNOOK_DB_PATH: path };
  const run = (command: string, args: string[], input = "") =>
    spawnSync(process.execPath, ["scripts/users.ts", command, ...args], { input, env, encoding: "utf8" });
  /** The documented one-liner, `bun run user:<command> -- <flags>`. Bun echoes the script line on stderr, not stdout. */
  const runScript = (command: string, args: string[], input = "") =>
    spawnSync(process.execPath, ["run", `user:${command}`, "--", ...args], { input, env, encoding: "utf8" });
  const login = (username: string, password: string) =>
    app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": `10.9.${Math.floor(Math.random() * 250)}.1` },
      body: JSON.stringify({ username, password }),
    });
  const cleanup = () => {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { db, app, run, runScript, login, cleanup };
}

test("--password-stdin sets the password once, the user logs in, and the password is never printed", async () => {
  const { db, run, runScript, login, cleanup } = host();
  try {
    insertUsers(db, [{ id: "rohan-id", name: "Rohan", username: "rohan" }]);
    const set = runScript("passwd", ["--username", "rohan", "--password-stdin"], `${PASSWORD}\n`);
    expect(set.status, set.stderr).toBe(0);
    expect(set.stdout).toBe("");
    expect(set.stderr).toContain("Password set for rohan (Rohan)");
    expect(set.stderr).not.toContain(PASSWORD);
    expect((await login("rohan", PASSWORD)).status).toBe(200);

    const other = "another fixture password";
    for (const [input, reason] of [
      [`${other}\n${other}\n`, "Send one line on stdin"],
      ["short\n", "Use at least 8 characters."],
      ["", "Use at least 8 characters."],
    ] as const) {
      const refused = run("passwd", ["--username", "rohan", "--password-stdin"], input);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain(reason);
      expect(refused.stdout + refused.stderr).not.toContain(other);
    }
    expect((await login("rohan", PASSWORD)).status).toBe(200);

    const piped = run("passwd", ["--username", "rohan"], `${other}\n${other}\n`);
    expect(piped.status).toBe(1);
    expect(piped.stderr).toContain("Refusing to read a password from a pipe");
    expect(piped.stdout + piped.stderr).not.toContain(other);
    const pipedAdd = run("add", ["--username", "ananya", "--name", "Ananya"], `${other}\n${other}\n`);
    expect(pipedAdd.status).toBe(1);
    expect(pipedAdd.stderr).toContain("Refusing to read a password from a pipe");
    expect((await login("rohan", other)).status).toBe(401);

    const taken = run("add", ["--username", "ROHAN", "--name", "Copy"]);
    expect(taken.status).toBe(1);
    expect(taken.stderr).toContain('Another user already has the username "rohan".');

    const added = run("add", ["--username", "ananya", "--name", "Ananya", "--password-stdin"], `${other}\n`);
    expect(added.status, added.stderr).toBe(0);
    expect(added.stdout + added.stderr).not.toContain(other);
    expect((await login("ananya", other)).status).toBe(200);
    expect(findIdentityRole(db, findUserByUsername(db, "ananya")?.id ?? "")).toBe("admin");
    expect(findUser(db, "rohan-id")?.username).toBe("rohan");

    const short = run("add", ["--username", "sam", "--name", "Sam", "--password-stdin"], "short\n");
    expect(short.status).toBe(1);
    expect(short.stderr).toContain("Use at least 8 characters.");
    expect(findUserByUsername(db, "sam")).toBeUndefined();
  } finally {
    cleanup();
  }
  // Each command process loads TypeScript on its own.
}, 60_000);

test("setting a password ends the user's sessions", async () => {
  const { db, app, run, login, cleanup } = host();
  try {
    await addLogin(db, "rohan", "Rohan");
    const cookie = (await login("rohan", PASSWORD)).headers.getSetCookie().find((line) => line.includes("session_token="))?.split(";")[0] ?? "";
    expect((await app.request("/api/v1/users/me", { headers: { cookie } })).status).toBe(200);
    const set = run("passwd", ["--username", "rohan", "--password-stdin"], "another fixture password\n");
    expect(set.status, set.stderr).toBe(0);
    expect((await app.request("/api/v1/users/me", { headers: { cookie } })).status).toBe(401);
  } finally {
    cleanup();
  }
}, 30_000);

test("user:list says what blocks each login, and user:rename renames by username", async () => {
  const { db, run, login, cleanup } = host();
  try {
    const rohan = await addLogin(db, "rohan", "Rohan");
    insertUsers(db, [{ id: "sam-id", name: "Sam", username: "sam" }]);

    const before = run("list", []);
    expect(before.status, before.stderr).toBe(0);
    const lines = before.stdout.trim().split("\n");
    expect(lines[0]).toMatch(/^username\s+name\s+keys\s+status\s+id$/);
    // Users created in the same millisecond tie on creation time, so compare by name: this test is about status, not order.
    const byName = (rows: string[][]) => [...rows].sort((a, b) => (a[1] ?? "").localeCompare(b[1] ?? ""));
    expect(byName(lines.slice(1).map((line) => line.split(/\s{2,}/)))).toEqual([
      ["rohan", "Rohan", "0", "ok", rohan.id],
      ["sam", "Sam", "0", "login blocked: no password", "sam-id"],
    ]);

    const set = run("passwd", ["--username", "sam", "--password-stdin"], `${PASSWORD}\n`);
    expect(set.status, set.stderr).toBe(0);
    const renamed = run("rename", ["--username", "sam", "--to", "Ananya"]);
    expect(renamed.status, renamed.stderr).toBe(0);
    expect(renamed.stderr).toContain("Renamed sam (Sam) to ananya (Sam).");
    expect(findUser(db, "sam-id")?.username).toBe("ananya");
    expect((await login("ananya", PASSWORD)).status).toBe(200);
    expect(run("list", []).stdout).toMatch(/ananya\s+Sam\s+0\s+ok\s+sam-id/);

    const taken = run("rename", ["--username", "ananya", "--to", "ROHAN"]);
    expect(taken.status).toBe(1);
    expect(findUser(db, "sam-id")?.username).toBe("ananya");
  } finally {
    cleanup();
  }
}, 60_000);

test("user:key prints only the new key, which acts as its user; user:keys lists it and user:key-revoke ends it", async () => {
  const { db, app, run, runScript, cleanup } = host();
  try {
    const rohan = await addLogin(db, "rohan", "Rohan");
    const made = runScript("key", ["--username", "rohan", "--name", "phone", "--scopes", "read,write", "--expires-days", "30"]);
    expect(made.status, made.stderr).toBe(0);
    expect(made.stdout).toMatch(/^wn_\S+\n$/);
    const secret = made.stdout.trim();
    expect(made.stderr).not.toContain(secret);
    expect(made.stderr).toContain('"phone" for rohan (Rohan): scopes read,write, expires');

    const me = await app.request("/api/v1/users/me", { headers: { "x-api-key": secret } });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ user: { id: rohan.id, name: "Rohan", username: "rohan" } });

    const listed = run("keys", ["--username", "rohan"]);
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).not.toContain(secret);
    const [header, row] = listed.stdout.trim().split("\n");
    expect(header).toMatch(/^id\s+name\s+scopes\s+created\s+last used\s+expires\s+state$/);
    const keyId = row?.split(/\s+/)[0] ?? "";
    expect(row).toMatch(/phone\s+read,write\s+\d{4}-\d\d-\d\d\s+\d{4}-\d\d-\d\d\s+\d{4}-\d\d-\d\d\s+active$/);

    const refused = run("key", ["--username", "rohan", "--name", "bad", "--scopes", "read,admin"]);
    expect(refused.status).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain("scopes");
    expect(run("key", ["--username", "nobody", "--name", "x", "--scopes", "read"]).stderr).toContain('No user has the username "nobody"');

    const revoked = run("key-revoke", ["--id", keyId]);
    expect(revoked.status, revoked.stderr).toBe(0);
    expect(revoked.stderr).toContain(`Revoked API key ${keyId} "phone" of rohan (Rohan).`);
    expect((await app.request("/api/v1/users/me", { headers: { "x-api-key": secret } })).status).toBe(401);
    expect(run("keys", ["--username", "rohan"]).stdout).toMatch(/revoked$/m);
    expect(run("key-revoke", ["--id", "no-such-key"]).stderr).toContain('No API key has the id "no-such-key"');
    expect(db.select().from(tables.authApiKeys).all()).toHaveLength(1);
  } finally {
    cleanup();
  }
}, 60_000);
