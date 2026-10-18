import { createHash, randomBytes } from "node:crypto";

import { getAuthTables } from "better-auth/db";
import { betterAuth } from "better-auth/minimal";
import { eq, getTableColumns, like } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig, WebSessionPolicy } from "../config.ts";
import * as tables from "../db/schema.ts";
import { verifyPassword } from "./passwords.ts";
import { LOGIN_RATE_LIMIT, SESSION_TTL_SECONDS, webAuthOptions, type WebAuth } from "./sessions.ts";
import { insertUsers, issueKey, testWebAuth } from "./test_users.ts";
import { createLogin, findIdentityRole, renameUser, setUserPassword } from "./users.ts";
import { memoryDatabase } from "../db/test_database.ts";
import { routeContract } from "../routes/_fields.ts";

const ORIGIN = "http://localhost:5173";
const PASSWORD = "correct horse battery";
const FIRST = "p1";
const SECOND = "p2";
const FIRST_LOGIN = "alex.k";
const SECOND_LOGIN = "sam";
const FIRST_USER = { id: FIRST, name: "Person 1", username: FIRST_LOGIN };
const LOOPBACK: WebSessionPolicy = { trustedOrigins: [ORIGIN], secureCookies: false };

interface SetupOptions {
  policy?: WebSessionPolicy;
  requireAuth?: boolean;
  demo?: AppConfig["demo"];
  /** Builds the library from these options to control password checks. */
  auth?: (options: ReturnType<typeof webAuthOptions>) => WebAuth;
}

function setup({ policy = LOOPBACK, requireAuth = true, demo, auth }: SetupOptions = {}) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  db.insert(tables.accounts).values({ id: "a1", name: "Checking" }).run();
  insertUsers(db, [
    { id: FIRST, name: "Person 1", username: FIRST_LOGIN },
    { id: SECOND, name: "Person 2", username: SECOND_LOGIN },
  ]);
  const config = {
    version: "test", revision: "test", timezone: "UTC", defaultCurrency: "INR", currencyMinorDigits: 2,
    requireAuth, demo, trustProxy: true, webSession: policy,
    ai: { enabled: false }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 },
  } as AppConfig;
  const secret = "test-session-secret-0123456789abcdef";
  const web = auth ? auth(webAuthOptions({ db, policy, secret })) : testWebAuth(db, policy);
  const app = createApp({ db, config, web });
  // Each setup gets its own client address so the process-wide login limiter carries nothing over.
  const address = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  const baseHeaders = { "content-type": "application/json", "x-forwarded-for": address };

  const login = (username: string, password: string, headers: Record<string, string> = {}) =>
    app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { ...baseHeaders, origin: ORIGIN, ...headers },
      body: JSON.stringify({ username, password }),
    });
  const cookieFrom = (response: Response): string => {
    const cookie = response.headers.getSetCookie().find((line) => line.includes("session_token="));
    if (!cookie) throw new Error("no session cookie was set");
    return cookie.split(";")[0] ?? "";
  };
  const call = (method: string, path: string, cookie: string | null, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { ...baseHeaders, ...(cookie ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const sameOrigin = { "sec-fetch-site": "same-origin" };
  return { db, sqlite, app, web, login, cookieFrom, call, sameOrigin };
}

test("telemetry is off in the library configuration", () => {
  const { db } = setup();
  expect(webAuthOptions({ db, policy: LOOPBACK, secret: "x".repeat(32) }).telemetry).toEqual({ enabled: false });
});

test("login status is false until one user has a password", async () => {
  const { db, web, call } = setup();
  const status = async () => (await call("GET", "/api/v1/auth/status", null)).json();
  expect(await status()).toEqual({ loginEnabled: false, setupRequired: false });
  await setUserPassword(web, db, FIRST, PASSWORD);
  expect(await status()).toEqual({ loginEnabled: true, setupRequired: false });
});

test.each([undefined, { username: FIRST_LOGIN, password: PASSWORD }])("public login status publishes demo credentials only when configured: %j", async (demo) => {
  const { db, web, call } = setup({ demo, requireAuth: true });
  await setUserPassword(web, db, FIRST, PASSWORD);
  const response = await call("GET", "/api/v1/auth/status", null);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await response.json();
  expect(body).toEqual({ loginEnabled: true, setupRequired: false, ...(demo ? { demo } : {}) });
  const schema = routeContract("GET", "/api/v1/auth/status")?.responses?.[200];
  if (!schema) throw new Error("Missing auth status contract");
  expect(schema.safeParse(body).success).toBe(true);
  expect(schema.safeParse({ loginEnabled: true, setupRequired: false, extra: true }).success).toBe(false);
  expect(schema.safeParse({ loginEnabled: true }).success).toBe(false);
  expect(schema.safeParse({ loginEnabled: true, setupRequired: false, demo: { username: FIRST_LOGIN } }).success).toBe(false);
  expect(schema.safeParse({ loginEnabled: true, setupRequired: false, demo: { username: FIRST_LOGIN, password: PASSWORD, extra: true } }).success).toBe(false);
});

test("an unknown username, a malformed one, a user with no password and a wrong password get one answer", async () => {
  const { db, web, login } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const answers = await Promise.all([
    login("nobody", PASSWORD),
    login("no spaces allowed", PASSWORD),
    login("x", PASSWORD),
    login(SECOND_LOGIN, PASSWORD),
    login(FIRST_LOGIN, "wrong password here"),
  ]);
  const bodies = await Promise.all(answers.map(async (response) => ({ status: response.status, body: await response.json() })));
  expect(bodies).toEqual(Array(5).fill({
    status: 401,
    body: { error: "Wrong username or password.", code: "invalid_credentials" },
  }));
  for (const response of answers) expect(response.headers.getSetCookie()).toEqual([]);
});

test("a username logs in as its user, in any letter case, and the user id is not a username", async () => {
  const { db, web, login, cookieFrom, call } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const upper = await login(FIRST_LOGIN.toUpperCase(), PASSWORD);
  expect(upper.status).toBe(200);
  expect(await upper.json()).toEqual({ user: FIRST_USER });
  const session = await call("GET", "/api/v1/users/me", cookieFrom(upper));
  expect(await session.json()).toEqual({ user: FIRST_USER });
  expect((await login(FIRST, PASSWORD)).status).toBe(401);
});

test("a renamed username logs in and the old one does not", async () => {
  const { db, web, login } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  await renameUser(web, FIRST, { username: "alex.new" });
  expect((await login(FIRST_LOGIN, PASSWORD)).status).toBe(401);
  expect((await login("alex.new", PASSWORD)).status).toBe(200);
});

test("login sets a strict, HttpOnly, 30-day session cookie and never returns the token", async () => {
  const { db, web, login } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const response = await login(FIRST_LOGIN, PASSWORD);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ user: FIRST_USER });
  const cookie = response.headers.getSetCookie().find((line) => line.startsWith("worthnook.session_token="));
  expect(cookie).toBeDefined();
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  expect(cookie).toContain("Path=/");
  expect(cookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
  // Plain-http loopback is the dev server: a Secure cookie would never be sent.
  expect(cookie).not.toContain("Secure");
});

test("an https origin gets a __Secure- cookie with the Secure flag", async () => {
  const origin = "https://money.example.org";
  const { db, web, app } = setup({ policy: { trustedOrigins: [origin], secureCookies: true } });
  await setUserPassword(web, db, FIRST, PASSWORD);
  const response = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", origin, "x-forwarded-for": "10.9.9.9" },
    body: JSON.stringify({ username: FIRST_LOGIN, password: PASSWORD }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.getSetCookie().find((line) => line.includes("session_token="));
  expect(cookie).toMatch(/^__Secure-worthnook\.session_token=/);
  expect(cookie).toContain("Secure");
});

test("a login form posted from another site is refused", async () => {
  const { db, web, login } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const crossSite: Record<string, string>[] = [
    { "content-type": "text/plain", origin: "https://evil.example" },
    { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "cross-site", origin: "https://evil.example" },
  ];
  for (const headers of crossSite) {
    const response = await login(FIRST_LOGIN, PASSWORD, headers);
    expect(response.status, JSON.stringify(headers)).toBe(403);
    expect(await response.json()).toMatchObject({ code: "cross_site_request" });
    expect(response.headers.getSetCookie()).toEqual([]);
  }
});

test("a session reads the ledger with no API key, and a missing session is a 401", async () => {
  const { db, web, login, cookieFrom, call } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  expect((await call("GET", "/api/v1/accounts", cookie)).status).toBe(200);
  expect(await (await call("GET", "/api/v1/users/me", cookie)).json()).toEqual({ user: FIRST_USER });
  expect((await call("GET", "/api/v1/accounts", null)).status).toBe(401);
  expect((await call("GET", "/api/v1/accounts", "worthnook.session_token=forged.value")).status).toBe(401);
});

test("a cookie-authenticated form post from another site is refused, and a same-origin one works", async () => {
  const { db, web, login, cookieFrom, call } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const body = { name: "Savings" };
  // The content types a browser form can send, which need no CORS preflight.
  const crossSite: Record<string, string>[] = [
    { "content-type": "text/plain", "sec-fetch-site": "cross-site" },
    { "content-type": "text/plain", "sec-fetch-site": "same-site" },
    { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
    { "content-type": "multipart/form-data; boundary=x", origin: "https://evil.example" },
    { "content-type": "text/plain" },
  ];
  for (const headers of crossSite) {
    const response = await call("POST", "/api/v1/accounts", cookie, body, headers);
    expect(response.status, JSON.stringify(headers)).toBe(403);
    expect(await response.json()).toMatchObject({ code: "cross_site_request" });
  }
  expect((await call("POST", "/api/v1/accounts", cookie, body, { origin: ORIGIN })).status).toBe(201);
  expect((await call("POST", "/api/v1/accounts", cookie, body, { "sec-fetch-site": "same-origin" })).status).toBe(201);
  expect((await call("POST", "/api/v1/accounts", cookie, body, { "content-type": "text/plain", origin: ORIGIN })).status).toBe(201);
});

test("an x-api-key request takes the key path even with a session cookie", async () => {
  const { db, web, login, cookieFrom, call } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  expect((await call("GET", "/api/v1/accounts", cookie, undefined, { "x-api-key": "wn_not-a-real-key" })).status).toBe(401);
  const secret = await issueKey(web, FIRST, ["read"]);
  expect((await call("GET", "/api/v1/accounts", null, undefined, { "x-api-key": secret })).status).toBe(200);
  expect((await call("GET", "/api/v1/users/me", null, undefined, { "x-api-key": secret })).status).toBe(200);
});

test("each login issues a new session id, so a planted cookie is never adopted", async () => {
  const { db, web, login, cookieFrom } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const first = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const second = cookieFrom(await login(FIRST_LOGIN, PASSWORD, { cookie: first }));
  expect(second).not.toBe(first);
  expect(db.select().from(tables.authSessions).all()).toHaveLength(2);
});

test("logout ends the session", async () => {
  const { db, web, login, cookieFrom, call } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const logout = await call("POST", "/api/v1/auth/logout", cookie, {}, { origin: ORIGIN });
  expect(logout.status).toBe(200);
  expect(logout.headers.getSetCookie().some((line) => line.startsWith("worthnook.session_token=;") && line.includes("Max-Age=0"))).toBe(true);
  expect((await call("GET", "/api/v1/accounts", cookie)).status).toBe(401);
  expect(db.select().from(tables.authSessions).all()).toEqual([]);
});

test("a client that sends no Origin can log out its own live session, but not a cross-site one", async () => {
  const { db, app, web, login, cookieFrom, call } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  await setUserPassword(web, db, SECOND, PASSWORD);

  // curl -X POST with only the cookie: no Origin, no content type, no body.
  const cli = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const other = cookieFrom(await login(SECOND_LOGIN, PASSWORD));
  const bare = await app.request("/api/v1/auth/logout", { method: "POST", headers: { cookie: cli } });
  expect(bare.status).toBe(200);
  expect(await bare.json()).toEqual({ ok: true });
  expect(bare.headers.getSetCookie().some((line) => line.startsWith("worthnook.session_token=;") && line.includes("Max-Age=0"))).toBe(true);
  expect((await call("GET", "/api/v1/accounts", cli)).status).toBe(401);
  expect((await call("GET", "/api/v1/accounts", other)).status).toBe(200);
  expect(db.select().from(tables.authSessions).all()).toHaveLength(1);

  // A JSON body without Origin works the same.
  const phone = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  expect((await call("POST", "/api/v1/auth/logout", phone, {})).status).toBe(200);
  expect((await call("GET", "/api/v1/accounts", phone)).status).toBe(401);

  // A cross-site request, or a cookie that names no live session, still meets the origin checks.
  const laptop = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const crossSite = await app.request("/api/v1/auth/logout", { method: "POST", headers: { cookie: laptop, "sec-fetch-site": "cross-site" } });
  expect(crossSite.status).toBe(403);
  expect((await call("GET", "/api/v1/accounts", laptop)).status).toBe(200);
  expect((await app.request("/api/v1/auth/logout", { method: "POST", headers: { cookie: cli } })).status).toBe(403);
});

test("log out everywhere ends every session of that user and no one else's", async () => {
  const { db, web, login, cookieFrom, call, sameOrigin } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  await setUserPassword(web, db, SECOND, PASSWORD);
  const laptop = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const phone = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const partner = cookieFrom(await login(SECOND_LOGIN, PASSWORD));
  expect((await call("POST", "/api/v1/auth/logout-everywhere", laptop, {}, { ...sameOrigin, origin: ORIGIN })).status).toBe(200);
  expect((await call("GET", "/api/v1/accounts", laptop)).status).toBe(401);
  expect((await call("GET", "/api/v1/accounts", phone)).status).toBe(401);
  expect((await call("GET", "/api/v1/accounts", partner)).status).toBe(200);
});

test("setting a password stores only an argon2id hash and ends that user's sessions", async () => {
  const { db, web, login, cookieFrom, call } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  await setUserPassword(web, db, FIRST, "a different long password");
  const rows = db.select().from(tables.authAccounts).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]?.password).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  expect(JSON.stringify(rows)).not.toContain(PASSWORD);
  expect((await call("GET", "/api/v1/accounts", cookie)).status).toBe(401);
  expect((await login(FIRST_LOGIN, PASSWORD)).status).toBe(401);
  expect((await login(FIRST_LOGIN, "a different long password")).status).toBe(200);
});

test("a login that proves the old password while it is being reset gets no session", async () => {
  // Holds the library's password verification open until the reset has written the new hash and ended every session.
  let verifying: () => void = () => {};
  const verifyStarted = new Promise<void>((resolve) => { verifying = resolve; });
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  const { db, web, login } = setup({
    auth: (options) => betterAuth({
      ...options,
      emailAndPassword: {
        ...options.emailAndPassword,
        password: {
          ...options.emailAndPassword.password,
          verify: async (input) => {
            const ok = await verifyPassword(input);
            verifying();
            await released;
            return ok;
          },
        },
      },
    }),
  });
  await setUserPassword(web, db, FIRST, PASSWORD);
  const pending = login(FIRST_LOGIN, PASSWORD);
  await verifyStarted;
  await setUserPassword(web, db, FIRST, "a different long password");
  release();
  const response = await pending;
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "invalid_credentials" });
  expect(db.select().from(tables.authSessions).all()).toEqual([]);
  // Whatever cookie the library set, the last word for it is a deletion.
  const cookies = response.headers.getSetCookie().filter((line) => line.includes("session_token="));
  expect(cookies.at(-1)).toContain("Max-Age=0");
});

test("a login that resumes an OAuth request while the password is reset gets no session and issues no code", async () => {
  let verifying: () => void = () => {};
  const verifyStarted = new Promise<void>((resolve) => { verifying = resolve; });
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  const { db, web, app, call } = setup({
    auth: (options) => betterAuth({
      ...options,
      emailAndPassword: {
        ...options.emailAndPassword,
        password: {
          ...options.emailAndPassword.password,
          verify: async (input) => {
            const ok = await verifyPassword(input);
            verifying();
            await released;
            return ok;
          },
        },
      },
    }),
  });
  await setUserPassword(web, db, FIRST, PASSWORD);
  const registered = await call("POST", "/oauth2/register", null, {
    redirect_uris: ["http://127.0.0.1:9/callback"], token_endpoint_auth_method: "none", client_name: "Race client",
  });
  expect(registered.status).toBe(201);
  const { client_id } = await registered.json() as { client_id: string };
  const challenge = createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url");
  const start = await app.request(`/oauth2/authorize?${new URLSearchParams({
    response_type: "code", client_id, redirect_uri: "http://127.0.0.1:9/callback", scope: "read", state: "s",
    code_challenge: challenge, code_challenge_method: "S256", resource: `${ORIGIN}/mcp`,
  })}`);
  expect(start.status).toBe(302);
  const oauthQuery = new URL(start.headers.get("location") ?? "", ORIGIN).search.slice(1);
  const pending = call("POST", "/api/v1/auth/login", null, { username: FIRST_LOGIN, password: PASSWORD, oauthQuery }, { origin: ORIGIN });
  await verifyStarted;
  await setUserPassword(web, db, FIRST, "a different long password");
  release();
  const response = await pending;
  expect(response.status).toBe(401);
  expect(db.select().from(tables.authSessions).all()).toEqual([]);
  expect(db.select().from(tables.authVerifications).where(like(tables.authVerifications.value, "%authorization_code%")).all()).toEqual([]);
});

test("the OAuth tables hold every field the provider writes, with its required columns NOT NULL", () => {
  const options = webAuthOptions({ db: drizzle(memoryDatabase(), { schema: tables }), policy: LOOPBACK, secret: "test-session-secret-0123456789abcdef" });
  const mapped: Record<string, SQLiteTable> = {
    oauthClient: tables.authOAuthClients,
    oauthResource: tables.authOAuthResources,
    oauthClientResource: tables.authOAuthClientResources,
    oauthAccessToken: tables.authOAuthAccessTokens,
    oauthRefreshToken: tables.authOAuthRefreshTokens,
    oauthConsent: tables.authOAuthConsents,
    oauthClientAssertion: tables.authOAuthClientAssertions,
  };
  const library = Object.entries(getAuthTables(options)).filter(([model]) => model.startsWith("oauth"));
  expect(library.map(([model]) => model).sort()).toEqual(Object.keys(mapped).sort());
  for (const [model, definition] of library) {
    const table = mapped[model];
    if (!table) throw new Error(`no table for ${model}`);
    const columns = getTableColumns(table);
    expect(Object.keys(columns).sort(), model).toEqual(["id", ...Object.keys(definition.fields)].sort());
    for (const [field, attribute] of Object.entries(definition.fields)) {
      expect(columns[field]?.notNull, `${model}.${field}`).toBe(attribute.required !== false);
    }
  }
});

test("an expired session is refused and its cookie is deleted", async () => {
  const { db, web, login, cookieFrom, call } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  db.update(tables.authSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(tables.authSessions.userId, FIRST)).run();
  const response = await call("GET", "/api/v1/accounts", cookie);
  expect(response.status).toBe(401);
  expect(response.headers.getSetCookie().some((line) => line.startsWith("worthnook.session_token=;"))).toBe(true);
});

test(`login allows ${LOGIN_RATE_LIMIT.max} attempts a minute per address, then answers 429`, async () => {
  const { db, web, login } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  for (let attempt = 0; attempt < LOGIN_RATE_LIMIT.max; attempt += 1) {
    expect((await login(FIRST_LOGIN, "wrong password here")).status).toBe(401);
  }
  const limited = await login(FIRST_LOGIN, PASSWORD);
  expect(limited.status).toBe(429);
  expect(await limited.json()).toMatchObject({ code: "rate_limited" });
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  expect((await login(FIRST_LOGIN, PASSWORD, { "x-forwarded-for": `10.200.${randomUUID().length}.1` })).status).toBe(200);
});

test("on an open server a keyless request may write", async () => {
  const { web, call } = setup({ requireAuth: false });
  expect((await call("GET", "/api/v1/accounts", null)).status).toBe(200);
  const entry = { accountId: "a1", amountCents: -100, date: "2026-09-15" };
  expect((await call("POST", "/api/v1/transactions", null, entry)).status).toBe(201);
  const key = await issueKey(web, FIRST, ["read"]);
  expect((await call("GET", "/api/v1/accounts", null, undefined, { "x-api-key": key })).status).toBe(200);
});

test("requireAuth accepts sessions and user keys and nothing else", async () => {
  const { db, web, login, cookieFrom, call } = setup({ requireAuth: true });
  await setUserPassword(web, db, FIRST, PASSWORD);
  expect((await call("GET", "/api/v1/accounts", null)).status).toBe(401);
  expect((await call("GET", "/api/v1/accounts", null, undefined, { "x-api-key": "not-a-key" })).status).toBe(401);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  expect((await call("GET", "/api/v1/accounts", cookie)).status).toBe(200);
  const key = await issueKey(web, FIRST, ["read"]);
  expect((await call("GET", "/api/v1/accounts", null, undefined, { "x-api-key": key })).status).toBe(200);
  expect((await call("GET", "/api/v1/health", null)).status).toBe(200);
});

test("with requireAuth off the server is open, but a session is still bound to its user", async () => {
  const { db, web, login, cookieFrom, call, sameOrigin } = setup({ requireAuth: false });
  await setUserPassword(web, db, FIRST, PASSWORD);
  expect((await call("GET", "/api/v1/accounts", null)).status).toBe(200);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const me = await call("GET", "/api/v1/users/me", cookie, undefined, sameOrigin);
  expect(await me.json()).toMatchObject({ user: { id: FIRST } });
});

test("login and logout bodies parse strictly", async () => {
  const { call } = setup();
  const login = await call("POST", "/api/v1/auth/login", null, { username: FIRST_LOGIN, password: PASSWORD, rememberMe: false });
  expect(login.status).toBe(400);
  expect((await login.json() as { error: string }).error).toContain("rememberMe");
  const old = await call("POST", "/api/v1/auth/login", null, { profileId: FIRST, password: PASSWORD });
  expect(old.status).toBe(400);
  expect((await old.json() as { error: string }).error).toContain("profileId");
  expect((await call("POST", "/api/v1/auth/logout", null, { callbackURL: "https://evil.example" })).status).toBe(400);
});

test("changing a password requires the current password and replaces all of that user's sessions", async () => {
  const { db, web, login, cookieFrom, call, sameOrigin } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  await setUserPassword(web, db, SECOND, PASSWORD);
  const laptop = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const phone = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const otherUser = cookieFrom(await login(SECOND_LOGIN, PASSWORD));
  const headers = { ...sameOrigin, origin: ORIGIN };
  const key = await issueKey(web, FIRST, ["read"]);
  const newPassword = "replacement fixture password";
  const wrong = await call("PUT", "/api/v1/users/me/password", laptop, { currentPassword: "wrong fixture password", newPassword }, headers);
  expect(wrong.status).toBe(400);
  expect(await wrong.json()).toEqual({ error: "Current password is incorrect.", code: "invalid_password" });
  expect((await call("GET", "/api/v1/users/me", laptop)).status).toBe(200);
  const changed = await call("PUT", "/api/v1/users/me/password", laptop, { currentPassword: PASSWORD, newPassword }, headers);
  expect(changed.status).toBe(200);
  expect(await changed.json()).toEqual({ ok: true });
  expect((await call("GET", "/api/v1/users/me", laptop)).status).toBe(401);
  expect((await call("GET", "/api/v1/users/me", phone)).status).toBe(401);
  expect((await call("GET", "/api/v1/users/me", cookieFrom(changed))).status).toBe(200);
  expect((await call("GET", "/api/v1/users/me", otherUser)).status).toBe(200);
  expect((await call("GET", "/api/v1/users/me", null, undefined, { "x-api-key": key })).status).toBe(200);
  expect((await login(FIRST_LOGIN, PASSWORD)).status).toBe(401);
  expect((await login(FIRST_LOGIN, newPassword)).status).toBe(200);
});

test("an eleven-character password can change to eight characters and back", async () => {
  const { db, web, login, cookieFrom, call, sameOrigin } = setup();
  const fixturePassword = "devpassword";
  const minimumPassword = "fixture8";
  await setUserPassword(web, db, FIRST, fixturePassword);
  let cookie = cookieFrom(await login(FIRST_LOGIN, fixturePassword));
  for (const { currentPassword, newPassword } of [
    { currentPassword: fixturePassword, newPassword: minimumPassword },
    { currentPassword: minimumPassword, newPassword: fixturePassword },
  ]) {
    const changed = await call("PUT", "/api/v1/users/me/password", cookie, {
      currentPassword, newPassword,
    }, { ...sameOrigin, origin: ORIGIN });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ ok: true });
    expect((await call("GET", "/api/v1/users/me", cookie)).status).toBe(401);
    cookie = cookieFrom(changed);
    expect((await call("GET", "/api/v1/users/me", cookie)).status).toBe(200);
    expect((await login(FIRST_LOGIN, currentPassword)).status).toBe(401);
    expect((await login(FIRST_LOGIN, newPassword)).status).toBe(200);
  }
});

test("password changes reject keys, cross-site requests and malformed bodies", async () => {
  const { db, web, login, cookieFrom, call, sameOrigin } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  const body = { currentPassword: PASSWORD, newPassword: "replacement fixture password" };
  const path = "/api/v1/users/me/password";
  expect((await call("PUT", path, null, body)).status).toBe(401);
  const key = await issueKey(web, FIRST, ["read", "write"]);
  expect((await call("PUT", path, null, body, { "x-api-key": key })).status).toBe(403);
  expect((await call("PUT", path, cookie, body, { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status).toBe(403);
  for (const invalid of [
    { ...body, revokeOtherSessions: false },
    { newPassword: body.newPassword },
    { ...body, newPassword: "x".repeat(7) },
    { ...body, newPassword: "x".repeat(129) },
  ]) {
    expect((await call("PUT", path, cookie, invalid, { ...sameOrigin, origin: ORIGIN })).status).toBe(400);
  }
  expect((await login(FIRST_LOGIN, PASSWORD)).status).toBe(200);
});

test("a missing credential account refuses password change with a client error", async () => {
  const { db, web, login, cookieFrom, call, sameOrigin } = setup();
  await setUserPassword(web, db, FIRST, PASSWORD);
  const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
  db.delete(tables.authAccounts).where(eq(tables.authAccounts.userId, FIRST)).run();
  const response = await call("PUT", "/api/v1/users/me/password", cookie, {
    currentPassword: PASSWORD, newPassword: "replacement fixture password",
  }, { ...sameOrigin, origin: ORIGIN });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: "Check the authentication details and try again.", code: "invalid_auth_request",
  });
  expect((await call("GET", "/api/v1/users/me", cookie)).status).toBe(200);
});

test.each(['{"message":"Library refusal without a code"}', 'Not JSON'])(
  "a library 400 without an error code stays a client error: %s",
  async (body) => {
    const { db, web, login, cookieFrom, call, sameOrigin } = setup({
      auth: (options) => {
        const web = betterAuth(options);
        return {
          ...web,
          handler: async (request: Request) => {
            if (new URL(request.url).pathname.endsWith("/change-password")) {
              return new Response(body, { status: 400 });
            }
            return web.handler(request);
          },
        };
      },
    });
    await setUserPassword(web, db, FIRST, PASSWORD);
    const cookie = cookieFrom(await login(FIRST_LOGIN, PASSWORD));
    const response = await call("PUT", "/api/v1/users/me/password", cookie, {
      currentPassword: PASSWORD, newPassword: "replacement fixture password",
    }, { ...sameOrigin, origin: ORIGIN });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Check the authentication details and try again.", code: "invalid_auth_request",
    });
    expect((await call("GET", "/api/v1/users/me", cookie)).status).toBe(200);
    expect((await login(FIRST_LOGIN, PASSWORD)).status).toBe(200);
  },
);

test("a login createLogin writes matches one the library writes: same row shape, same login, same password reset", async () => {
  const { db, sqlite, web, login, cookieFrom, call } = setup();
  const created = await createLogin(db, { username: "Member.One", name: "Member One", password: PASSWORD }, { role: "member", precondition: "any_install" });
  if (created.kind !== "created") throw new Error(`createLogin refused: ${created.kind}`);
  const context = await web.$context;
  const library = await context.internalAdapter.createUser(
    { name: "Library User", email: `${randomUUID()}@users.worthnook.invalid`, emailVerified: false, username: "library.user" },
    { method: "admin" },
  );
  await setUserPassword(web, db, library.id, PASSWORD);

  const kinds = (row: unknown) => Object.fromEntries(Object.entries(row ?? {}).map(([column, value]) => [column, value === null ? "null" : typeof value]));
  const userRow = (id: string) => sqlite.query("SELECT * FROM auth_users WHERE id = ?").get(id);
  const passwordRows = (id: string) => sqlite.query("SELECT * FROM auth_accounts WHERE user_id = ?").all(id);
  const userKinds = {
    id: "string", name: "string", email: "string", email_verified: "number", image: "null",
    username: "string", role: "string", created_at: "number", updated_at: "number",
  };
  const passwordKinds = {
    id: "string", account_id: "string", provider_id: "string", user_id: "string", access_token: "null", refresh_token: "null",
    id_token: "null", access_token_expires_at: "null", refresh_token_expires_at: "null", scope: "null", password: "string",
    created_at: "number", updated_at: "number",
  };
  for (const [id, role] of [[created.user.id, "member"], [library.id, "admin"]] as const) {
    expect(kinds(userRow(id))).toEqual(userKinds);
    expect(userRow(id)).toMatchObject({
      id: expect.stringMatching(/^[A-Za-z0-9]{32}$/),
      email: expect.stringMatching(/^[0-9a-f-]{36}@users\.worthnook\.invalid$/),
      email_verified: 0,
      role,
    });
    const passwords = passwordRows(id);
    expect(passwords.map(kinds)).toEqual([passwordKinds]);
    expect(passwords[0]).toMatchObject({
      id: expect.stringMatching(/^[A-Za-z0-9]{32}$/),
      account_id: id,
      provider_id: "credential",
      password: expect.stringMatching(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/),
    });
  }

  expect(await web.api.isUsernameAvailable({ body: { username: "MEMBER.ONE" } })).toEqual({ available: false });
  await expect(renameUser(web, FIRST, { username: "member.one" })).rejects.toThrow();

  const session = await login("Member.One", PASSWORD);
  expect(session.status).toBe(200);
  expect((await login("library.user", PASSWORD)).status).toBe(200);
  const me = await call("GET", "/api/v1/users/me", cookieFrom(session));
  expect(await me.json()).toEqual({ user: { id: created.user.id, name: "Member One", username: "member.one" } });

  await setUserPassword(web, db, created.user.id, "a different long password");
  expect((await call("GET", "/api/v1/users/me", cookieFrom(session))).status).toBe(401);
  expect((await login("member.one", PASSWORD)).status).toBe(401);
  expect((await login("member.one", "a different long password")).status).toBe(200);
  expect(findIdentityRole(db, created.user.id)).toBe("member");
});
