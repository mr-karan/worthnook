import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, expect, test } from "vitest";

import { createApp } from "../app.ts";
import { insertUsers, testWebAuth } from "../auth/test_users.ts";
import { findIdentityRole, listUsers } from "../auth/users.ts";
import type { AppConfig, WebSessionPolicy } from "../config.ts";
import * as tables from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

const ORIGIN = "http://localhost:5173";
const PASSWORD = "first admin password";
const OTHER_PASSWORD = "another password here";
const POLICY: WebSessionPolicy = { trustedOrigins: [ORIGIN], secureCookies: false };
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup({ policy = POLICY }: { policy?: WebSessionPolicy } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "worthnook-setup-route-"));
  directories.push(dataDir);
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    version: "test", revision: "test", timezone: "UTC", defaultCurrency: "INR", currencyMinorDigits: 2,
    dataDir, requireAuth: true, trustProxy: true, webSession: policy,
    ai: { enabled: false }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 },
  } as AppConfig;
  const web = testWebAuth(db, policy);
  const app = createApp({ db, config, web });
  const address = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": address, origin: ORIGIN, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const claim = (fields: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    post("/api/v1/auth/setup", { username: "Owner", name: "  Asha K  ", password: PASSWORD, ...fields }, headers);
  const login = (username: string, password: string) => post("/api/v1/auth/login", { username, password });
  const status = async () => (await app.request("/api/v1/auth/status")).json();
  return { db, sqlite, app, dataDir, post, claim, login, status };
}

test("setup creates one admin directly from the form, and the browser then logs in normally", async () => {
  const { db, claim, login, status } = setup();
  expect(await status()).toEqual({ loginEnabled: false, setupRequired: true });
  const created = await claim();
  expect(created.status).toBe(201);
  expect(created.headers.getSetCookie()).toEqual([]);
  const body = await created.json() as { user: { id: string } };
  expect(body).toEqual({ user: { id: body.user.id, name: "Asha K", username: "owner" } });
  expect(findIdentityRole(db, body.user.id)).toBe("admin");
  expect(await status()).toEqual({ loginEnabled: true, setupRequired: false });

  const session = await login("owner", PASSWORD);
  expect(session.status).toBe(200);
  expect(await session.json()).toEqual({ user: { id: body.user.id, name: "Asha K", username: "owner" } });
});

test("a replay never changes the password or makes a second admin", async () => {
  const { claim, login } = setup();
  expect((await claim()).status).toBe(201);
  const replay = await claim({ password: OTHER_PASSWORD });
  expect(replay.status).toBe(409);
  expect(await replay.json()).toEqual({ error: "This Worthnook already has an admin. Log in instead.", code: "setup_complete" });
  const another = await claim({ username: "second", password: OTHER_PASSWORD });
  expect(another.status).toBe(409);
  expect((await login("owner", OTHER_PASSWORD)).status).toBe(401);
  expect((await login("owner", PASSWORD)).status).toBe(200);
  expect((await login("second", OTHER_PASSWORD)).status).toBe(401);
});

test("two claims at the same moment make exactly one admin", async () => {
  const { db, claim } = setup();
  const answers = await Promise.all([claim({ username: "first" }), claim({ username: "second" }), claim({ username: "third" })]);
  expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409, 409]);
  expect(listUsers(db)).toHaveLength(1);
});

test("a passwordless user keeps setup closed on a direct setup request", async () => {
  const { db, claim, status } = setup();
  insertUsers(db, [{ id: "p1", name: "Person 1" }]);
  expect(await status()).toEqual({ loginEnabled: false, setupRequired: false });
  const answer = await claim();
  expect(answer.status).toBe(409);
  expect(listUsers(db)).toEqual([{ id: "p1", name: "Person 1", username: "p1" }]);
});

test("without browser login setup is refused before the body is read", async () => {
  const { db, claim } = setup({ policy: { trustedOrigins: [], secureCookies: true } });
  const answer = await claim();
  expect(answer.status).toBe(503);
  expect((await answer.json() as { code: string }).code).toBe("login_unavailable");
  expect(listUsers(db)).toEqual([]);
});

test.each([
  ["no Origin", { origin: "" }],
  ["another Origin", { origin: "https://evil.example" }],
  ["the right host on another port", { origin: "http://localhost:5174" }],
])("setup from %s is refused", async (_case, headers) => {
  const { db, app } = setup();
  const answer = await app.request("/api/v1/auth/setup", {
    method: "POST",
    headers: { "content-type": "application/json", ...(headers.origin ? { origin: headers.origin } : {}) },
    body: JSON.stringify({ username: "owner", name: "Owner", password: PASSWORD }),
  });
  expect(answer.status).toBe(403);
  expect((await answer.json() as { code: string }).code).toBe("origin_refused");
  expect(listUsers(db)).toEqual([]);
});

test("setup takes no credential, and a stale cookie or key does not get in its way", async () => {
  const { claim } = setup();
  const answer = await claim({}, { cookie: "worthnook.session_token=stale.value", "x-api-key": "wn_stale" });
  expect(answer.status).toBe(201);
});

test.each([
  ["malformed JSON", "{", 400, "invalid_json"],
  ["an unknown field", { username: "owner", name: "Owner", password: PASSWORD, role: "member" }, 400, "validation_failed"],
  ["a missing field", { username: "owner", password: PASSWORD }, 400, "validation_failed"],
  ["a display name over 64 characters", { username: "owner", name: "n".repeat(65), password: PASSWORD }, 400, "validation_failed"],
  ["a display name with a control character", { username: "owner", name: "Asha\u0007", password: PASSWORD }, 400, "validation_failed"],
  ["a blank display name", { username: "owner", name: "   ", password: PASSWORD }, 400, "validation_failed"],
  ["a body over 4 KB", { username: "owner", name: "Owner", password: PASSWORD, pad: "x".repeat(5000) }, 413, "payload_too_large"],
] as const)("setup refuses %s", async (_case, body, statusCode, errorCode) => {
  const { db, post } = setup();
  const answer = await post("/api/v1/auth/setup", body);
  expect(answer.status).toBe(statusCode);
  expect((await answer.json() as { code: string }).code).toBe(errorCode);
  expect(listUsers(db)).toEqual([]);
});

test.each([
  ["username", { username: "a b" }, "A username uses only a to z, 0 to 9, dot, underscore and hyphen."],
  ["password", { password: "short" }, "Use at least 8 characters."],
] as const)("a refused %s names the field and creates nothing", async (field, fields, problem) => {
  const { db, claim } = setup();
  const answer = await claim(fields);
  expect(answer.status).toBe(400);
  expect(await answer.json()).toEqual({ error: problem, code: "invalid_login", field });
  expect(listUsers(db)).toEqual([]);
});

test("setup attempts are limited per address before any account is created", async () => {
  const { claim } = setup();
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 11; attempt += 1) statuses.push((await claim({ password: "short" })).status);
  expect(statuses).toEqual([...Array(10).fill(400), 429]);
  expect((await claim()).status).toBe(429);
});

test("a database fault during setup answers a generic 500 that names no SQL", async () => {
  const { sqlite, db, claim } = setup();
  sqlite.run("CREATE TRIGGER refuse_credentials BEFORE INSERT ON auth_accounts BEGIN SELECT RAISE(ABORT, 'secret internal detail'); END");
  const answer = await claim();
  expect(answer.status).toBe(500);
  expect(await answer.json()).toEqual({ error: "Internal server error.", code: "internal_error" });
  expect(listUsers(db)).toEqual([]);
});

test("a stale setup-code field is refused rather than silently accepted", async () => {
  const { db, claim } = setup();
  const answer = await claim({ code: "retired-claim-code" });
  expect(answer.status).toBe(400);
  expect(listUsers(db)).toEqual([]);
});
