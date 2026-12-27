import { expect, test, vi } from "vitest";

import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const owner = { username: "Karan", name: "Karan S", password: "correct horse battery" };

function cookieOf(headers: Headers): string {
  const cookie = headers.get("set-cookie") ?? "";
  return cookie.split(";")[0]!;
}

test("setup claims the one owner once, signs in, and stores only a hash of the token", async () => {
  const { app, db } = testApp({ requireAuth: true });
  expect((await send(app, "GET", "/api/v1/auth/status")).body).toMatchObject({
    setupRequired: true, loggedIn: false, currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "UTC", aiEnabled: false,
  });
  const claimed = await send(app, "POST", "/api/v1/auth/setup", owner);
  expect(claimed.status).toBe(201);
  expect(claimed.body.user).toEqual({ id: expect.stringMatching(/^[a-f0-9-]{36}$/), role: "owner", username: "karan", name: "Karan S" });
  expect(claimed.body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const cookie = claimed.headers.get("set-cookie")!;
  expect(cookie).toContain("worthnook_session=");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Lax");
  expect(cookie).toContain("Path=/");
  expect(cookie).not.toContain("Secure");
  const stored = db.select().from(schema.sessions).all();
  expect(stored).toHaveLength(1);
  expect(stored[0]!.tokenHash).not.toBe(claimed.body.token);
  expect(db.select().from(schema.users).get()!.passwordHash).toMatch(/^\$argon2id\$/);

  const second = await send(app, "POST", "/api/v1/auth/setup", { ...owner, username: "intruder" });
  expect(second.status).toBe(409);
  expect(second.body.code).toBe("already_setup");
  expect(db.select().from(schema.users).all()).toHaveLength(1);
});

test("a cookie or a Bearer token opens the API; nothing else does", async () => {
  const { app } = testApp({ requireAuth: true });
  const claimed = await send(app, "POST", "/api/v1/auth/setup", owner);
  expect((await send(app, "GET", "/api/v1/accounts")).status).toBe(401);
  expect((await send(app, "GET", "/api/v1/accounts", undefined, { authorization: "Bearer nope" })).status).toBe(401);
  expect((await send(app, "GET", "/api/v1/accounts", undefined, { cookie: cookieOf(claimed.headers) })).status).toBe(200);
  const login = await send(app, "POST", "/api/v1/auth/login", { username: "KARAN", password: owner.password }, { "user-agent": "Worthnook-Agent" });
  expect(login.status).toBe(200);
  const bearer = { authorization: `Bearer ${login.body.token}` };
  expect((await send(app, "GET", "/api/v1/auth/me", undefined, bearer)).body).toEqual({ id: claimed.body.user.id, role: "owner", username: "karan", name: "Karan S" });
  expect((await send(app, "GET", "/api/v1/auth/status", undefined, bearer)).body).toMatchObject({
    setupRequired: false, loggedIn: true, owner: { username: "karan", name: "Karan S" },
  });
  expect((await send(app, "GET", "/api/v1/auth/status")).body).not.toHaveProperty("owner");
  // Public paths stay public.
  expect((await send(app, "GET", "/api/v1/health")).status).toBe(200);
});

test("a wrong password and an unknown user fail the same way", async () => {
  const { app } = testApp({ requireAuth: true });
  await send(app, "POST", "/api/v1/auth/setup", owner);
  for (const body of [{ username: "karan", password: "wrong password" }, { username: "nobody", password: owner.password }]) {
    const res = await send(app, "POST", "/api/v1/auth/login", body);
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ code: "invalid_credentials", error: "Wrong username or password." });
  }
});

test("logout ends only that session and clears the cookie", async () => {
  const { app } = testApp({ requireAuth: true });
  const web = await send(app, "POST", "/api/v1/auth/setup", owner);
  const phone = await send(app, "POST", "/api/v1/auth/login", { username: "karan", password: owner.password });
  const out = await send(app, "POST", "/api/v1/auth/logout", undefined, { cookie: cookieOf(web.headers) });
  expect(out.body).toEqual({ ok: true });
  expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
  expect((await send(app, "GET", "/api/v1/accounts", undefined, { cookie: cookieOf(web.headers) })).status).toBe(401);
  expect((await send(app, "GET", "/api/v1/accounts", undefined, { authorization: `Bearer ${phone.body.token}` })).status).toBe(200);
});

test("a password change needs the current password and signs out every other session", async () => {
  const { app } = testApp({ requireAuth: true });
  const web = await send(app, "POST", "/api/v1/auth/setup", owner);
  const phone = await send(app, "POST", "/api/v1/auth/login", { username: "karan", password: owner.password });
  const asWeb = { cookie: cookieOf(web.headers) };
  const wrong = await send(app, "POST", "/api/v1/auth/password", { currentPassword: "nope nope", newPassword: "a new long password" }, asWeb);
  expect(wrong.status).toBe(403);
  expect((await send(app, "POST", "/api/v1/auth/password", { currentPassword: owner.password, newPassword: "short" }, asWeb)).status).toBe(400);
  const changed = await send(app, "POST", "/api/v1/auth/password", { currentPassword: owner.password, newPassword: "a new long password" }, asWeb);
  expect(changed.status).toBe(200);
  expect((await send(app, "GET", "/api/v1/accounts", undefined, asWeb)).status).toBe(200);
  expect((await send(app, "GET", "/api/v1/accounts", undefined, { authorization: `Bearer ${phone.body.token}` })).status).toBe(401);
  expect((await send(app, "POST", "/api/v1/auth/login", { username: "karan", password: owner.password })).status).toBe(401);
  expect((await send(app, "POST", "/api/v1/auth/login", { username: "karan", password: "a new long password" })).status).toBe(200);
  expect((await send(app, "POST", "/api/v1/auth/password", { currentPassword: "x", newPassword: "a new long password" })).status).toBe(401);
});

test("a cookie write from another site is refused, and a Bearer client is never origin-checked", async () => {
  const { app } = testApp({ requireAuth: true });
  const web = await send(app, "POST", "/api/v1/auth/setup", owner);
  const body = { name: "Bank" };
  const foreign = await send(app, "POST", "http://money.tail.ts.net/api/v1/accounts", body, {
    cookie: cookieOf(web.headers), origin: "https://evil.example", host: "money.tail.ts.net",
  });
  expect(foreign.status).toBe(403);
  const same = await send(app, "POST", "http://money.tail.ts.net/api/v1/accounts", body, {
    cookie: cookieOf(web.headers), origin: "http://money.tail.ts.net", host: "money.tail.ts.net",
  });
  expect(same.status).toBe(201);
  const native = await send(app, "POST", "http://money.tail.ts.net/api/v1/accounts", body, {
    authorization: `Bearer ${web.body.token}`, origin: "https://evil.example", host: "money.tail.ts.net",
  });
  expect(native.status).toBe(201);
});

test("the cookie is Secure behind HTTPS, and setup refuses weak input", async () => {
  const { app } = testApp({ requireAuth: true });
  expect((await send(app, "POST", "/api/v1/auth/setup", { ...owner, password: "short" })).status).toBe(400);
  expect((await send(app, "POST", "/api/v1/auth/setup", { ...owner, username: "has space" })).status).toBe(400);
  expect((await send(app, "POST", "/api/v1/auth/setup", { ...owner, role: "admin" })).status).toBe(400);
  const claimed = await send(app, "POST", "/api/v1/auth/setup", owner, { "x-forwarded-proto": "https" });
  expect(claimed.headers.get("set-cookie")).toContain("Secure");
});

test("with auth off, the API is open and status reports logged in once an owner exists", async () => {
  const { app } = testApp({ requireAuth: false });
  expect((await send(app, "GET", "/api/v1/accounts")).status).toBe(200);
  expect((await send(app, "GET", "/api/v1/auth/status")).body).toMatchObject({ setupRequired: true, loggedIn: false });
  await send(app, "POST", "/api/v1/auth/setup", owner);
  expect((await send(app, "GET", "/api/v1/auth/status")).body).toMatchObject({ setupRequired: false, loggedIn: true });
});

test("a session ends 30 days after its last use", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { app } = testApp({ requireAuth: true });
    const claimed = await send(app, "POST", "/api/v1/auth/setup", owner);
    const later = async (days: number) => {
      vi.setSystemTime(Date.now() + days * 86_400_000);
      return (await send(app, "GET", "/api/v1/accounts", undefined, { cookie: cookieOf(claimed.headers) })).status;
    };
    expect([await later(29), await later(29), await later(31)]).toEqual([200, 200, 401]);
  } finally { vi.useRealTimers(); }
});

test("a read-only session is Bearer only", async () => {
  const { app } = testApp({ requireAuth: true });
  await send(app, "POST", "/api/v1/auth/setup", owner);
  const { body } = await send(app, "POST", "/api/v1/auth/login", { username: "karan", password: owner.password, scope: "read-only" });
  expect((await send(app, "GET", "/api/v1/accounts", undefined, { authorization: `Bearer ${body.token}` })).status).toBe(200);
  expect((await send(app, "GET", "/api/v1/accounts", undefined, { cookie: `worthnook_session=${body.token}` })).status).toBe(403);
});

test("an eleventh login within a minute is refused", async () => {
  const { app } = testApp({ requireAuth: true });
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await send(app, "POST", "/api/v1/auth/login", {})).status);
  expect(statuses).toEqual([...Array<number>(10).fill(400), 429]);
});
