import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import { issueKey, insertUsers, testWebAuth } from "../auth/test_users.ts";
import { createLogin, listUsers } from "../auth/users.ts";
import type { AppConfig, WebSessionPolicy } from "../config.ts";
import * as tables from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

const ORIGIN = "http://localhost:5173";
const PASSWORD = "admin fixture password";
const NEW_PASSWORD = "reset fixture password";
const POLICY: WebSessionPolicy = { trustedOrigins: [ORIGIN], secureCookies: false };

async function setup({ requireAuth = true }: { requireAuth?: boolean } = {}) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    version: "test", revision: "test", timezone: "UTC", defaultCurrency: "INR", currencyMinorDigits: 2,
    requireAuth, trustProxy: true, webSession: POLICY,
    ai: { enabled: false }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 },
  } as AppConfig;
  const web = testWebAuth(db, POLICY);
  const app = createApp({ db, config, web });
  const admin = await createLogin(db, { username: "admin", name: "Admin", password: PASSWORD }, { role: "admin", precondition: "install_unclaimed" });
  const member = await createLogin(db, { username: "member", name: "Member", password: PASSWORD }, { role: "member", precondition: "any_install" });
  if (admin.kind !== "created" || member.kind !== "created") throw new Error("fixture users were not created");
  const address = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const base = { "content-type": "application/json", "x-forwarded-for": address };
  const login = (username: string, password: string) => app.request("/api/v1/auth/login", {
    method: "POST", headers: { ...base, origin: ORIGIN }, body: JSON.stringify({ username, password }),
  });
  const sessionOf = async (username: string, password = PASSWORD): Promise<string> => {
    const response = await login(username, password);
    const cookie = response.headers.getSetCookie().find((line) => line.includes("session_token="));
    if (!cookie) throw new Error(`no session for ${username}`);
    return cookie.split(";")[0] ?? "";
  };
  const call = (method: string, path: string, credential: { cookie?: string; key?: string } = {}, body?: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
    app.request(path, {
      method,
      headers: {
        ...base, ...headers,
        ...(credential.cookie ? { cookie: credential.cookie } : {}),
        ...(credential.key ? { "x-api-key": credential.key } : {}),
      },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  return { db, app, web, adminId: admin.user.id, memberId: member.user.id, login, sessionOf, call };
}

const ROUTES = [
  ["GET", "/api/v1/admin/users", undefined],
  ["POST", "/api/v1/admin/users", { username: "newbie", name: "Newbie", password: NEW_PASSWORD }],
  ["PATCH", "/api/v1/admin/users/ID", { name: "Renamed" }],
  ["POST", "/api/v1/admin/users/ID/password", { password: NEW_PASSWORD }],
] as const;

test("an admin session lists every user with role and login availability", async () => {
  const { db, adminId, memberId, sessionOf, call } = await setup();
  insertUsers(db, [{ id: "p9", name: "No password" }]);
  for (const [id, createdAt] of [[adminId, "2026-01-01"], [memberId, "2026-01-02"], ["p9", "2026-01-03"]] as const) {
    db.update(tables.authUsers).set({ createdAt: new Date(createdAt) }).where(eq(tables.authUsers.id, id)).run();
  }
  const answer = await call("GET", "/api/v1/admin/users", { cookie: await sessionOf("admin") }, undefined, {});
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ users: [
    { id: adminId, name: "Admin", username: "admin", role: "admin", canLogIn: true },
    { id: memberId, name: "Member", username: "member", role: "member", canLogIn: true },
    { id: "p9", name: "No password", username: "p9", role: "admin", canLogIn: false },
  ] });
});

test.each(ROUTES)("%s %s refuses a member session and writes nothing", async (method, path, body) => {
  const { db, memberId, sessionOf, call } = await setup();
  const before = JSON.stringify(listUsers(db));
  const answer = await call(method, path.replace("ID", memberId), { cookie: await sessionOf("member") }, body);
  expect(answer.status).toBe(403);
  expect(await answer.json()).toEqual({ error: "Only an admin can manage household logins.", code: "admin_required" });
  expect(JSON.stringify(listUsers(db))).toBe(before);
});

test.each(ROUTES)("%s %s refuses keys, a key with a cookie, and no credential", async (method, path, body) => {
  const { web, adminId, sessionOf, call } = await setup();
  const target = path.replace("ID", adminId);
  const key = await issueKey(web, adminId, ["read", "write"]);
  const cookie = await sessionOf("admin");
  for (const credential of [{ key }, { key, cookie }]) {
    const answer = await call(method, target, credential, body);
    expect(answer.status, JSON.stringify(Object.keys(credential))).toBe(403);
    expect((await answer.json() as { code: string }).code).toBe("insufficient_scope");
  }
  expect((await call(method, target, {}, body)).status).toBe(401);
});

test.each(ROUTES)("%s %s needs a session even on an open server", async (method, path, body) => {
  const { adminId, call } = await setup({ requireAuth: false });
  expect((await call(method, path.replace("ID", adminId), {}, body)).status).toBe(401);
});

test.each(ROUTES.filter(([method]) => method !== "GET"))("%s %s needs the web app's Origin, JSON included", async (method, path, body) => {
  const { db, adminId, sessionOf, call } = await setup();
  const cookie = await sessionOf("admin");
  const before = JSON.stringify(listUsers(db));
  const refused: Array<Record<string, string>> = [{}, { origin: "https://evil.example" }, { "sec-fetch-site": "same-origin" }];
  for (const headers of refused) {
    const answer = await call(method, path.replace("ID", adminId), { cookie }, body, headers);
    expect(answer.status).toBe(403);
    expect((await answer.json() as { code: string }).code).toBe("origin_refused");
  }
  expect(JSON.stringify(listUsers(db))).toBe(before);
});

test("the role is read from the database on every request", async () => {
  const { db, adminId, sessionOf, call } = await setup();
  const cookie = await sessionOf("admin");
  expect((await call("GET", "/api/v1/admin/users", { cookie })).status).toBe(200);
  db.update(tables.authUsers).set({ role: "member" }).where(eq(tables.authUsers.id, adminId)).run();
  expect((await call("GET", "/api/v1/admin/users", { cookie })).status).toBe(403);
});

test("an admin adds a member by default, an admin on request, and each logs in with a stable id", async () => {
  const { sessionOf, call, login } = await setup();
  const cookie = await sessionOf("admin");
  const member = await call("POST", "/api/v1/admin/users", { cookie }, { username: "Riya", name: " Riya S ", password: NEW_PASSWORD });
  expect(member.status).toBe(201);
  const created = (await member.json() as { user: { id: string } }).user;
  expect(created).toEqual({ id: created.id, name: "Riya S", username: "riya", role: "member", canLogIn: true });
  const admin = await call("POST", "/api/v1/admin/users", { cookie }, { username: "kabir", name: "Kabir", password: NEW_PASSWORD, role: "admin" });
  expect((await admin.json() as { user: { role: string } }).user.role).toBe("admin");

  const session = await login("riya", NEW_PASSWORD);
  expect(session.status).toBe(200);
  expect(await session.json()).toEqual({ user: { id: created.id, name: "Riya S", username: "riya" } });
  const memberCookie = await sessionOf("riya", NEW_PASSWORD);
  expect((await call("GET", "/api/v1/admin/users", { cookie: memberCookie })).status).toBe(403);
});

test.each([
  ["malformed JSON", "{", "invalid_json"],
  ["an unknown field", { username: "newbie", name: "Newbie", password: NEW_PASSWORD, scopes: ["read"] }, "validation_failed"],
  ["an unknown role", { username: "newbie", name: "Newbie", password: NEW_PASSWORD, role: "owner" }, "validation_failed"],
  ["a display name over 64 characters", { username: "newbie", name: "n".repeat(65), password: NEW_PASSWORD }, "validation_failed"],
  ["a display name with a control character", { username: "newbie", name: "New\nbie", password: NEW_PASSWORD }, "validation_failed"],
  ["a short password", { username: "newbie", name: "Newbie", password: "short" }, "invalid_login"],
  ["a malformed username", { username: "new bie", name: "Newbie", password: NEW_PASSWORD }, "invalid_login"],
] as const)("adding a login refuses %s", async (_case, body, code) => {
  const { db, sessionOf, call } = await setup();
  const answer = await call("POST", "/api/v1/admin/users", { cookie: await sessionOf("admin") }, body);
  expect(answer.status).toBe(400);
  expect((await answer.json() as { code: string }).code).toBe(code);
  expect(listUsers(db)).toHaveLength(2);
});

test("adding a taken username is a conflict", async () => {
  const { db, sessionOf, call } = await setup();
  const answer = await call("POST", "/api/v1/admin/users", { cookie: await sessionOf("admin") }, { username: "MEMBER", name: "Again", password: NEW_PASSWORD });
  expect(answer.status).toBe(409);
  expect(await answer.json()).toEqual({ error: 'Another user already has the username "member".', code: "username_taken" });
  expect(listUsers(db)).toHaveLength(2);
});

test("a rename keeps the id, the target's sessions and keys, and the new username logs in", async () => {
  const { web, memberId, sessionOf, call, login } = await setup();
  const cookie = await sessionOf("admin");
  const memberCookie = await sessionOf("member");
  const key = await issueKey(web, memberId, ["read"]);
  const answer = await call("PATCH", `/api/v1/admin/users/${memberId}`, { cookie }, { username: "Meera", name: "Meera N" });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ user: { id: memberId, name: "Meera N", username: "meera", role: "member", canLogIn: true } });
  expect((await call("GET", "/api/v1/users/me", { cookie: memberCookie })).status).toBe(200);
  expect(await (await call("GET", "/api/v1/users/me", { key })).json()).toEqual({ user: { id: memberId, name: "Meera N", username: "meera" } });
  expect((await login("member", PASSWORD)).status).toBe(401);
  expect((await login("meera", PASSWORD)).status).toBe(200);
  const unchanged = await call("PATCH", `/api/v1/admin/users/${memberId}`, { cookie }, { username: "meera" });
  expect(unchanged.status).toBe(200);
});

test.each([
  ["a taken username", { username: "admin" }, 409, "username_taken"],
  ["a malformed username", { username: "x" }, 400, "invalid_login"],
  ["an empty change", {}, 400, "validation_failed"],
  ["a blank display name", { name: "  " }, 400, "validation_failed"],
  ["an unknown field", { name: "Fine", role: "admin" }, 400, "validation_failed"],
] as const)("a rename refuses %s and changes nothing", async (_case, body, statusCode, code) => {
  const { db, memberId, sessionOf, call } = await setup();
  const before = JSON.stringify(listUsers(db));
  const answer = await call("PATCH", `/api/v1/admin/users/${memberId}`, { cookie: await sessionOf("admin") }, body);
  expect(answer.status).toBe(statusCode);
  expect((await answer.json() as { code: string }).code).toBe(code);
  expect(JSON.stringify(listUsers(db))).toBe(before);
});

test("rename and reset of a user that does not exist are not found", async () => {
  const { sessionOf, call } = await setup();
  const cookie = await sessionOf("admin");
  for (const [method, path, body] of [["PATCH", "/api/v1/admin/users/nobody", { name: "X" }], ["POST", "/api/v1/admin/users/nobody/password", { password: NEW_PASSWORD }]] as const) {
    const answer = await call(method, path, { cookie }, body);
    expect(answer.status).toBe(404);
    expect((await answer.json() as { code: string }).code).toBe("user_not_found");
  }
});

test("a password reset ends the target's browser sessions, keeps its API keys and sets the new password", async () => {
  const { web, memberId, sessionOf, call, login } = await setup();
  const cookie = await sessionOf("admin");
  const memberCookie = await sessionOf("member");
  const key = await issueKey(web, memberId, ["read", "write"]);
  const answer = await call("POST", `/api/v1/admin/users/${memberId}/password`, { cookie }, { password: NEW_PASSWORD });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ ok: true });
  expect((await call("GET", "/api/v1/users/me", { cookie: memberCookie })).status).toBe(401);
  expect((await call("GET", "/api/v1/users/me", { key })).status).toBe(200);
  expect((await login("member", PASSWORD)).status).toBe(401);
  expect((await login("member", NEW_PASSWORD)).status).toBe(200);
  expect((await call("GET", "/api/v1/users/me", { cookie })).status).toBe(200);
});

test("an admin who resets their own password ends their own session too", async () => {
  const { adminId, sessionOf, call, login } = await setup();
  const cookie = await sessionOf("admin");
  expect((await call("POST", `/api/v1/admin/users/${adminId}/password`, { cookie }, { password: NEW_PASSWORD })).status).toBe(200);
  expect((await call("GET", "/api/v1/admin/users", { cookie })).status).toBe(401);
  expect((await login("admin", NEW_PASSWORD)).status).toBe(200);
});

test("a reset gives a passwordless user a login", async () => {
  const { db, sessionOf, call, login } = await setup();
  insertUsers(db, [{ id: "p9", name: "No password", username: "nopass" }]);
  const cookie = await sessionOf("admin");
  expect((await call("POST", "/api/v1/admin/users/p9/password", { cookie }, { password: NEW_PASSWORD })).status).toBe(200);
  expect((await login("nopass", NEW_PASSWORD)).status).toBe(200);
});

test.each([
  ["a short password", { password: "short" }, "invalid_login"],
  ["an unknown field", { password: NEW_PASSWORD, revokeKeys: true }, "validation_failed"],
  ["malformed JSON", "{", "invalid_json"],
] as const)("a password reset refuses %s and keeps the old password", async (_case, body, code) => {
  const { memberId, sessionOf, call, login } = await setup();
  const answer = await call("POST", `/api/v1/admin/users/${memberId}/password`, { cookie: await sessionOf("admin") }, body);
  expect(answer.status).toBe(400);
  expect((await answer.json() as { code: string }).code).toBe(code);
  expect((await login("member", PASSWORD)).status).toBe(200);
});

test("a database fault answers a generic 500 that names no SQL", async () => {
  const { db, sessionOf, call } = await setup();
  const cookie = await sessionOf("admin");
  db.$client.run("CREATE TRIGGER refuse_users BEFORE INSERT ON auth_users BEGIN SELECT RAISE(ABORT, 'secret internal detail'); END");
  const answer = await call("POST", "/api/v1/admin/users", { cookie }, { username: "newbie", name: "Newbie", password: NEW_PASSWORD });
  expect(answer.status).toBe(500);
  expect(await answer.json()).toEqual({ error: "Internal server error.", code: "internal_error" });
});


test("a different uniqueness fault during rename stays a generic 500", async () => {
  const { db, memberId, sessionOf, call } = await setup();
  const cookie = await sessionOf("admin");
  db.$client.run("CREATE TRIGGER refuse_rename BEFORE UPDATE ON auth_users BEGIN UPDATE auth_users SET email = (SELECT email FROM auth_users WHERE username = 'admin') WHERE id = OLD.id; END");
  const answer = await call("PATCH", `/api/v1/admin/users/${memberId}`, { cookie }, { username: "renamed" });
  expect(answer.status).toBe(500);
  expect(await answer.json()).toEqual({ error: "Internal server error.", code: "internal_error" });
  expect(listUsers(db).find((user) => user.id === memberId)?.username).toBe("member");
});
