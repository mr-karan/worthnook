import { eq } from "drizzle-orm";
import { expect, test } from "vitest";

import { deviceName } from "../auth/device_name.ts";
import { hashToken } from "../auth/sessions.ts";
import { passkeys, passwordResets, sessions, users } from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const auth = "/api/v1/auth";
const password = "fixture passphrase";
const newPassword = "another passphrase";
const bearer = (token: string) => ({ authorization: "Bearer " + token });

async function household() {
  // Behind a proxy, so that each request can come from another address and stay under the limit.
  const { app, db } = testApp({ requireAuth: true, trustProxy: true, publicUrl: "https://home.example" });
  const setup = (await send(app, "POST", auth + "/setup", { username: "priya", password })).body;
  const owner = bearer(setup.token);
  const join = async (username: string, role: string) => {
    const { url } = (await send(app, "POST", auth + "/invites", { role }, owner)).body;
    return (await send(app, "POST", auth + "/invites/accept", { token: url.split("#")[1], username, password })).body;
  };
  const member = await join("arjun", "member");
  const create = (id = member.user.id, as = owner, body?: unknown) => send(app, "POST", `${auth}/members/${id}/password-reset`, body, as);
  const link = async () => ((await create()).body.url as string).split("#")[1]!;
  let address = 0;
  const from = () => ({ "x-forwarded-for": `10.0.0.${++address}` });
  const check = async (token: string) => (await send(app, "POST", auth + "/password-reset/check", { token }, from())).body;
  const redeem = (token: string) => send(app, "POST", auth + "/password-reset", { token, newPassword }, from());
  const login = async (typed: string) => (await send(app, "POST", auth + "/login", { username: "arjun", password: typed }, from())).status;
  return { app, db, owner, ownerId: setup.user.id as string, member, join, create, link, check, redeem, login };
}

test("an owner's reset link sets a new password once and ends that member's sessions", async () => {
  const { app, db, owner, ownerId, member, create, check, redeem, login } = await household();
  const made = await create();
  expect(made.status).toBe(201);
  const [page, token] = made.body.url.split("#");
  expect(page).toBe("https://home.example/app/reset");
  expect(token).toMatch(/^[\w-]{43}$/);
  const saved = db.select().from(passwordResets).get()!;
  expect(saved.tokenHash).toBe(hashToken(token));
  expect(saved.expiresAt - saved.createdAt).toBe(3_600_000);
  expect(await check(token)).toEqual({ valid: true, name: "arjun", username: "arjun" });
  expect((await send(app, "POST", auth + "/password-reset", { token, newPassword: "short" })).status).toBe(400);

  const key = (id: string, userId: string) => ({ id, userId, credentialId: id, publicKey: "fixture", deviceType: "multiDevice", name: id });
  db.insert(passkeys).values([key("theirs", member.user.id), key("owners", ownerId)]).run();
  const done = await redeem(token);
  expect(done).toMatchObject({ status: 200, body: { username: "arjun" } });
  expect(done.body.recoveryCodes).toHaveLength(8);
  expect(db.select().from(passkeys).all().map(row => row.id)).toEqual(["owners"]);
  const recover = async (code: string) => (await send(app, "POST", auth + "/recovery/login", { username: "arjun", code })).status;
  expect([await recover(member.recoveryCodes[0]), await recover(done.body.recoveryCodes[0])]).toEqual([401, 200]);
  expect(done.headers.get("set-cookie")).toBeNull();
  expect((await send(app, "GET", auth + "/me", undefined, bearer(member.token))).status).toBe(401);
  expect((await send(app, "GET", auth + "/me", undefined, owner)).status).toBe(200);
  expect([await login(password), await login(newPassword)]).toEqual([401, 200]);
  expect(await redeem(token)).toMatchObject({ status: 404, body: { code: "invalid_reset" } });
  expect((await check(token)).reason).toBe("used");
});

test("a reset link stops working when it is replaced, expires, or the password or person changes", async () => {
  const { app, db, owner, member, link, check, redeem } = await household();
  const refused = async (token: string, reason: string) => {
    expect(await check(token)).toMatchObject({ valid: false, reason });
    expect((await redeem(token)).status).toBe(404);
  };
  const first = await link(), second = await link();
  await refused(first, "cancelled");
  expect((await check(second)).valid).toBe(true);
  await send(app, "POST", auth + "/password", { currentPassword: password, newPassword: password }, bearer(member.token));
  await refused(second, "cancelled");
  const third = await link();
  db.update(passwordResets).set({ expiresAt: Date.now() - 1 }).where(eq(passwordResets.tokenHash, hashToken(third))).run();
  await refused(third, "expired");
  const fourth = await link();
  db.update(users).set({ disabled: true }).where(eq(users.id, member.user.id)).run();
  await refused(fourth, "cancelled");
  expect((await send(app, "POST", `${auth}/members/${member.user.id}/password-reset`, undefined, owner)).status).toBe(404);
  await refused("made-up", "unknown");
});

test("only an owner who has just logged in, or gives their password, can make a reset link, and never for an owner", async () => {
  const { app, db, owner, ownerId, member, join, create } = await household();
  expect(await create(member.user.id, bearer(member.token))).toMatchObject({ status: 403, body: { code: "forbidden" } });
  const token = (await send(app, "POST", "/api/v1/tokens", { name: "Agent", scope: "full" }, owner)).body.token;
  expect((await create(member.user.id, bearer(token))).status).toBe(403);
  const other = await join("neha", "owner");
  for (const id of [ownerId, other.user.id]) expect(await create(id)).toMatchObject({ status: 409, body: { code: "owner_reset" } });
  db.update(sessions).set({ createdAt: Date.now() - 601_000 }).run();
  expect(await create()).toMatchObject({ status: 403, body: { code: "reauth_required" } });
  expect((await create(member.user.id, owner, { currentPassword: "wrong" })).body.code).toBe("invalid_credentials");
  expect((await create(member.user.id, owner, { currentPassword: password })).status).toBe(201);
});

test("reset links are limited like logins", async () => {
  const { app } = testApp({ requireAuth: true });
  const statuses = [];
  for (let i = 0; i < 11; i++) statuses.push((await send(app, "POST", auth + (i % 2 ? "/password-reset/check" : "/password-reset"), { token: "x", ...(i % 2 ? {} : { newPassword }) })).status);
  expect(statuses.at(-1)).toBe(429);
  expect(statuses.slice(0, 10)).not.toContain(429);
});

const FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

test("a person sees and signs out only their own devices", async () => {
  const { app, owner, member } = await household();
  const login = async (agent: string) => bearer((await send(app, "POST", auth + "/login", { username: "arjun", password }, { "user-agent": agent })).body.token);
  const phone = await login(IPHONE), laptop = await login(FIREFOX);
  const status = async (as: Record<string, string>) => (await send(app, "GET", auth + "/me", undefined, as)).status;
  const list = async (as: Record<string, string>) => (await send(app, "GET", auth + "/sessions", undefined, as)).body.sessions;

  const seen = await list(laptop);
  expect(seen).toHaveLength(3);
  expect(seen[0]).toEqual({ id: expect.any(String), device: "Firefox on Windows", createdAt: expect.any(Number), lastUsedAt: expect.any(Number), current: true });
  expect(seen.filter((row: { current: boolean }) => row.current)).toHaveLength(1);
  const phoneId = seen.find((row: { device: string }) => row.device === "Safari on iPhone").id;
  const [ownerSession] = await list(owner);
  expect((await send(app, "DELETE", `${auth}/sessions/${ownerSession.id}`, undefined, laptop)).status).toBe(404);
  expect((await send(app, "DELETE", `${auth}/sessions/${phoneId}`, undefined, laptop)).status).toBe(200);
  expect([await status(phone), await status(laptop), await status(owner)]).toEqual([401, 200, 200]);

  expect((await send(app, "DELETE", auth + "/sessions", undefined, laptop)).status).toBe(200);
  expect([await status(bearer(member.token)), await status(laptop), await status(owner)]).toEqual([401, 200, 200]);
  expect(await list(laptop)).toHaveLength(1);
});

test.each([
  [FIREFOX, "Firefox on Windows"], [IPHONE, "Safari on iPhone"],
  ["Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36", "Chrome on Android"],
  ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0", "Edge on Mac"],
  ["curl/8.9.1", "Unknown device"], [null, "Unknown device"],
])("names a device from %s", (agent, name) => { expect(deviceName(agent)).toBe(name); });
