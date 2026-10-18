import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig, WebSessionPolicy } from "../config.ts";
import * as tables from "../db/schema.ts";
import { ROUTE_SCOPES, type Scope } from "./scopes.ts";
import { insertUsers, issueKey, testWebAuth } from "./test_users.ts";
import { setUserPassword } from "./users.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { HDFC_SEPTEMBER, hdfcXlsx } from "../statements/fixtures/synthetic.ts";

const ORIGIN = "http://localhost:5173";
const FIRST = "p1";
const SECOND = "p2";
const PASSWORD = "correct horse battery";

function setup({ open = false } = {}) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(tables.accounts).values({ id: "a1", name: "Checking" }).run();
  db.insert(tables.transactions).values({
    id: "t1", accountId: "a1", date: "2026-09-15", amountCents: -1200, payeeName: "Market", origin: "manual",
  }).run();
  insertUsers(db, [
    { id: FIRST, name: "Person 1", username: "first" },
    { id: SECOND, name: "Person 2", username: "second" },
  ]);
  const policy: WebSessionPolicy = { trustedOrigins: [ORIGIN], secureCookies: false };
  const config = {
    version: "test", revision: "test", timezone: "UTC", defaultCurrency: "INR", currencyMinorDigits: 2,
    requireAuth: !open, trustProxy: true, webSession: policy,
    ai: { enabled: false }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 },
  } as AppConfig;
  const web = testWebAuth(db, policy);
  const app = createApp({ db, config, web });
  const issue = (scopes: Scope[], userId = FIRST) => issueKey(web, userId, scopes);
  const call = (method: string, path: string, key: string | undefined, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: {
        "content-type": "application/json", "x-forwarded-for": "10.1.2.3",
        ...(key === undefined ? {} : { "x-api-key": key }), ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const loginAs = async (userId: string, username: string): Promise<string> => {
    await setUserPassword(web, db, userId, PASSWORD);
    const response = await call("POST", "/api/v1/auth/login", undefined, { username, password: PASSWORD }, { origin: ORIGIN });
    const cookie = response.headers.getSetCookie().find((line) => line.includes("session_token="));
    if (!cookie) throw new Error("no session cookie was set");
    return cookie.split(";")[0] ?? "";
  };
  const asSession = (cookie: string) => ({ cookie, origin: ORIGIN });
  return { app, db, sqlite, call, issue, loginAs, asSession };
}

const concrete = (pattern: string) => pattern.replace(/:[a-zA-Z]+/g, "t1");

// A `write` key reaches every judgement route; keeping agents from them is the MCP adapter's rule.
const JUDGEMENT_ROUTES = [
  "POST /api/v1/transactions/:id/convert-to-transfer",
  "POST /api/v1/captures/:id/confirm",
  "POST /api/v1/captures/:id/dismiss",
];

test("a write key passes the scope check on every judgement route, and a read key does not", async () => {
  const { call, issue, sqlite } = setup();
  const writer = await issue(["read", "write"]);
  const reader = await issue(["read"]);
  for (const route of JUDGEMENT_ROUTES) {
    expect(ROUTE_SCOPES[route], route).toBe("write");
    const [method = "", pattern = ""] = route.split(" ");
    const allowed = await call(method, concrete(pattern), writer, {});
    expect([401, 403], route).not.toContain(allowed.status);
    const refused = await call(method, concrete(pattern), reader, {});
    expect(refused.status, route).toBe(403);
    expect(await refused.json(), route).toMatchObject({ code: "insufficient_scope", requiredScope: "write" });
  }
  sqlite.close();
});

test("a create that names a reviewer fails loudly, because rows carry no verdict", async () => {
  const { call, issue, sqlite } = setup();
  const writer = await issue(["read", "write"], SECOND);
  const stale = await call("POST", "/api/v1/transactions", writer, { accountId: "a1", amountCents: -500, date: "2026-09-20", reviewedBy: null });
  expect(stale.status).toBe(400);
  expect(await stale.json()).toMatchObject({ code: "validation_failed" });
  sqlite.close();
});

test("scopes gate each class of route", async () => {
  const { call, issue, sqlite } = setup();
  const reader = await issue(["read"]);
  expect((await call("GET", "/api/v1/accounts", reader)).status).toBe(200);
  const write = await call("POST", "/api/v1/accounts", reader, { name: "Savings" });
  expect(write.status).toBe(403);
  expect(await write.json()).toMatchObject({ code: "insufficient_scope", requiredScope: "write" });
  expect((await call("GET", "/api/v1/keys", reader)).status).toBe(403);

  const writer = await issue(["write"]);
  expect((await call("GET", "/api/v1/accounts", writer)).status).toBe(403);
  const ingest = await call("POST", "/api/v1/sms/ingest", writer, { sender: "HDFCBK", body: "Rs 100 debited from a/c XX1234 on 20-09-26" });
  expect([401, 403]).not.toContain(ingest.status);

  const unknown = await call("GET", "/api/v1/nowhere", await issue(["read", "write"]));
  expect(unknown.status).toBe(403);
  expect(await unknown.json()).toMatchObject({ code: "insufficient_scope", requiredScope: null });
  sqlite.close();
});

test("an open server still binds a presented key to its user and scopes", async () => {
  const { call, issue, sqlite } = setup({ open: true });
  expect((await call("GET", "/api/v1/accounts", undefined)).status).toBe(200);
  const reader = await issue(["read"]);
  const me = await call("GET", "/api/v1/users/me", reader);
  expect(me.status).toBe(200);
  expect(await me.json()).toMatchObject({ user: { id: FIRST } });
  const write = await call("POST", "/api/v1/transactions", reader, { accountId: "a1", amountCents: -500, date: "2026-09-20" });
  expect(write.status).toBe(403);
  expect(await write.json()).toMatchObject({ code: "insufficient_scope", requiredScope: "write" });
  expect((await call("GET", "/api/v1/accounts", "not-a-key")).status).toBe(401);
  sqlite.close();
});

test("a session creates a key for its own user; the key works, and is 401 once revoked", async () => {
  const { call, loginAs, asSession, sqlite } = setup();
  const session = asSession(await loginAs(FIRST, "first"));
  const created = await call("POST", "/api/v1/keys", undefined, { name: "Agent", scopes: ["read", "write"] }, session);
  expect(created.status).toBe(201);
  const { key, secret } = await created.json() as { key: { id: string }; secret: string };
  expect(secret).toMatch(/^wn_[A-Za-z]{64}$/);
  expect(key).toMatchObject({ name: "Agent", scopes: ["read", "write"], lastUsedAt: null, expiresAt: null, revoked: false });

  expect((await call("GET", "/api/v1/accounts", secret)).status).toBe(200);

  const listed = await call("GET", "/api/v1/keys", undefined, undefined, session);
  const text = await listed.text();
  expect(text).not.toContain(secret);
  expect(JSON.parse(text)).toMatchObject({ keys: [{ id: key.id, lastUsedAt: expect.any(Number), revoked: false }] });

  const revoked = await call("DELETE", `/api/v1/keys/${key.id}`, undefined, undefined, session);
  expect(revoked.status).toBe(200);
  expect(await revoked.json()).toMatchObject({ key: { id: key.id, revoked: true } });
  const after = await call("GET", "/api/v1/accounts", secret);
  expect(after.status).toBe(401);
  expect(await after.json()).toMatchObject({ code: "unauthorized" });
  sqlite.close();
});

test("a session of one user cannot obtain any credential that acts as another", async () => {
  const { call, issue, loginAs, asSession, sqlite } = setup();
  const first = asSession(await loginAs(FIRST, "first"));
  // No field names an owner: the strict body refuses every spelling of one.
  for (const owner of [{ userId: SECOND }, { profileId: SECOND }, { referenceId: SECOND }, { ownerId: SECOND }]) {
    const refused = await call("POST", "/api/v1/keys", undefined, { name: "x", scopes: ["read", "write"], ...owner }, first);
    expect(refused.status, JSON.stringify(owner)).toBe(400);
  }
  const created = await call("POST", "/api/v1/keys", undefined, { name: "Mine", scopes: ["read", "write"] }, first);
  const { secret } = await created.json() as { secret: string };
  expect(await (await call("GET", "/api/v1/users/me", secret)).json()).toMatchObject({ user: { id: FIRST } });

  const theirs = await issue(["read"], SECOND);
  const listed = await (await call("GET", "/api/v1/keys", undefined, undefined, first)).json() as { keys: Array<{ name: string }> };
  expect(listed.keys.map((key) => key.name)).toEqual(["Mine"]);
  const second = asSession(await loginAs(SECOND, "second"));
  const secondKeys = await (await call("GET", "/api/v1/keys", undefined, undefined, second)).json() as { keys: Array<{ id: string }> };
  const theirId = secondKeys.keys[0]?.id ?? "";
  expect((await call("DELETE", `/api/v1/keys/${theirId}`, undefined, undefined, first)).status).toBe(404);
  expect((await call("GET", "/api/v1/accounts", theirs)).status).toBe(200);
  sqlite.close();
});

test("a write key manages only its own user's keys and cannot give scopes it lacks", async () => {
  const { call, issue, sqlite } = setup();
  const writer = await issue(["write"]);
  const refused = await call("POST", "/api/v1/keys", writer, { name: "Reader", scopes: ["read", "write"] });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ code: "insufficient_scope", requiredScope: "read" });
  const created = await call("POST", "/api/v1/keys", writer, { name: "Writer", scopes: ["write"], expiresInDays: 7 });
  expect(created.status).toBe(201);
  const { key } = await created.json() as { key: { expiresAt: number } };
  expect(key.expiresAt).toBeGreaterThan(Date.now() + 6 * 86_400_000);
  const listed = await (await call("GET", "/api/v1/keys", writer)).json() as { keys: Array<{ name: string }> };
  expect(listed.keys.map((row) => row.name).sort()).toEqual(["Writer", "test"]);
  const reader = await issue(["read"]);
  for (const [method, path] of [["GET", "/api/v1/keys"], ["POST", "/api/v1/keys"]] as const) {
    const response = await call(method, path, reader, method === "POST" ? { name: "x", scopes: ["read"] } : undefined);
    expect(response.status, `${method} ${path}`).toBe(403);
    expect(await response.json()).toMatchObject({ code: "insufficient_scope", requiredScope: "write" });
  }
  sqlite.close();
});

test("a key made with a retired scope reads as write, and a new key cannot ask for one", async () => {
  const { call, db, issue, sqlite } = setup();
  const keyIds = () => db.select({ id: tables.authApiKeys.id }).from(tables.authApiKeys).all().map((row) => row.id);
  // Rewrite a fresh key's stored permissions the way an older server wrote them.
  const retire = async (scopes: string[]) => {
    const before = new Set(keyIds());
    const secret = await issue(["read"]);
    const id = keyIds().find((candidate) => !before.has(candidate)) ?? "";
    db.update(tables.authApiKeys).set({ permissions: JSON.stringify({ worthnook: scopes }) })
      .where(eq(tables.authApiKeys.id, id)).run();
    return secret;
  };
  const phone = await retire(["read", "capture", "judge"]);
  const ingest = await call("POST", "/api/v1/sms/ingest", phone, { sender: "HDFCBK", body: "Rs 100 debited from a/c XX1234 on 20-09-26" });
  expect([401, 403]).not.toContain(ingest.status);
  expect((await call("PUT", "/api/v1/transactions/t1/tags", phone, { tagIds: [] })).status).toBe(200);
  const admin = await retire(["admin"]);
  expect((await call("GET", "/api/v1/accounts", admin)).status).toBe(403);
  const listed = await (await call("GET", "/api/v1/keys", admin)).json() as { keys: Array<{ scopes: string[] }> };
  expect(listed.keys.map((key) => key.scopes.join(",")).sort()).toEqual(["read,write", "write"]);
  for (const scope of ["capture", "judge", "admin"]) {
    const refused = await call("POST", "/api/v1/keys", phone, { name: "x", scopes: [scope] });
    expect(refused.status, scope).toBe(400);
  }
  sqlite.close();
});

test("who-am-I is 401 for a browser without a session, even on an open server", async () => {
  const { call, sqlite } = setup({ open: true });
  const response = await call("GET", "/api/v1/users/me", undefined);
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "unauthorized" });
  sqlite.close();
});

test("a keyless request to an open server acts as no user, so it cannot make or list keys", async () => {
  const { call, sqlite } = setup({ open: true });
  for (const [method, path, body] of [
    ["GET", "/api/v1/keys", undefined],
    ["POST", "/api/v1/keys", { name: "x", scopes: ["read"] }],
    ["DELETE", "/api/v1/keys/anything", undefined],
  ] as const) {
    const response = await call(method, path, undefined, body);
    expect(response.status, `${method} ${path}`).toBe(403);
    expect(await response.json()).toMatchObject({ code: "user_required" });
  }
  sqlite.close();
});

test("key management validates input strictly", async () => {
  const { call, issue, sqlite } = setup();
  const writer = await issue(["read", "write"]);
  for (const body of [
    { name: "x", scopes: ["root"] },
    { name: "x", scopes: [] },
    { name: "x", scopes: ["read", "read"] },
    { name: " ", scopes: ["read"] },
    { name: "x".repeat(65), scopes: ["read"] },
    { name: "x", scopes: ["read"], expiresInDays: 0 },
    { name: "x", scopes: ["read"], expiresInDays: 366 },
    { name: "x", scopes: ["read"], stale: 1 },
  ]) {
    expect((await call("POST", "/api/v1/keys", writer, body)).status, JSON.stringify(body)).toBe(400);
  }
  expect((await call("DELETE", "/api/v1/keys/missing", writer)).status).toBe(404);
  expect((await call("GET", "/api/v1/accounts", "wn_not-a-real-key")).status).toBe(401);
  expect((await call("GET", "/api/v1/accounts", undefined)).status).toBe(401);
  sqlite.close();
});

test("a user's key and a session upload a binary statement byte for byte", async () => {
  const { app, sqlite, issue, loginAs, asSession } = setup();
  try {
    // A middleware that read the body as text would re-encode XLSX bytes and break the zip.
    const upload = (headers: Record<string, string>) => {
      const form = new FormData();
      form.set("accountId", "a1");
      form.set("file", new File([hdfcXlsx(HDFC_SEPTEMBER)], "september.xlsx"));
      return app.request("/api/v1/import/statements", { method: "POST", headers: { "x-forwarded-for": "10.1.2.3", ...headers }, body: form });
    };
    // AI is off, so a clean file stops at the AI check and a corrupted one at unreadable_file.
    for (const response of [
      await upload({ "x-api-key": await issue(["write"]) }),
      await upload(asSession(await loginAs(FIRST, "first"))),
    ]) {
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "ai_not_configured" });
    }
  } finally {
    sqlite.close();
  }
});
