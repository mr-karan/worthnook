import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";
import { hashToken } from "../auth/sessions.ts";
import * as schema from "../db/schema.ts";
import { memoryDatabase, seedSettings } from "../db/test_database.ts";
import { onLedgerChange } from "../repos/command.ts";
import { send, testApp } from "../test_support.ts";

const account = { username: "owner", password: "fixture passphrase" };
const bearer = (token: string) => ({ authorization: "Bearer " + token });
const base = "/api/v1/auth";
const origin = "https://home.example";
async function household() {
  const { app, db } = testApp({ requireAuth: true, publicUrl: origin });
  const { body } = await send(app, "POST", base + "/setup", account);
  const auth = bearer(body.token);
  const post = (path: string, input: unknown = {}) => send(app, "POST", base + path, input, auth);
  return { app, db, auth, post, body };
}

test("upgrade preserves the legacy owner's password and existing sessions", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8"));
  sqlite.run("CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)");
  for (const entry of journal.entries.slice(0, 2)) {
    sqlite.exec(readFileSync("drizzle/" + entry.tag + ".sql", "utf8"));
    sqlite.run("INSERT INTO __drizzle_migrations(hash,created_at) VALUES (?,?)", ["fixture", entry.when]);
  }
  seedSettings(db);
  const passwordHash = await Bun.password.hash(account.password);
  sqlite.run("INSERT INTO owner (id,username,name,password_hash) VALUES ('owner','owner','Sam',?)", [passwordHash]);
  sqlite.run("INSERT INTO sessions (id,token_hash,expires_at) VALUES ('legacy',?,?)", [hashToken("old"), Date.now() + 60000]);
  migrate(db, { migrationsFolder: "./drizzle" });
  const { app } = testApp({ requireAuth: true }, db);
  const me = await send(app, "GET", base + "/me", undefined, bearer("old"));
  expect(me.body).toMatchObject({ name: "Sam", role: "owner", id: expect.stringMatching(/^[a-f0-9-]{36}$/) });
  expect((await send(app, "POST", base + "/login", account)).body.user).toEqual(me.body);
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
  sqlite.close();
});

test("recovery codes are hashed, replaced, single-use and allow a password reset", async () => {
  const { db, app, body, post, auth } = await household();
  expect(body.recoveryCodes).toHaveLength(8);
  expect(db.select().from(schema.recoveryCodes).all().map(row => row.codeHash)).toEqual(body.recoveryCodes.map(hashToken));
  const recover = (code: string) => send(app, "POST", base + "/recovery/login", { username: "OWNER", code });
  db.update(schema.sessions).set({ createdAt: Date.now() - 601000 }).run();
  for (const path of ["/passkeys/register/options", "/recovery/regenerate"]) {
    expect(await post(path)).toMatchObject({ status: 403, body: { code: "reauth_required" } });
  }
  const renewed = await post("/recovery/regenerate", { currentPassword: account.password });
  expect(renewed.body.recoveryCodes).toHaveLength(8);
  expect((await recover(body.recoveryCodes[0])).status).toBe(401);
  const code = renewed.body.recoveryCodes[0];
  expect(code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
  const login = await recover(code);
  expect(login.status).toBe(200);
  expect((await recover(code)).status).toBe(401);
  for (const [index, typed] of [(c: string) => c.replaceAll("-", ""), (c: string) => ` ${c.toLowerCase().replaceAll("-", " ")} `].entries()) {
    expect((await recover(typed(renewed.body.recoveryCodes[index + 1]))).status).toBe(200);
  }
  const recovered = bearer(login.body.token);
  expect((await send(app, "POST", base + "/password", { newPassword: "new password" }, recovered)).status).toBe(200);
  expect((await send(app, "GET", base + "/me", undefined, auth)).status).toBe(401);
  expect((await send(app, "POST", base + "/password", { newPassword: "another password" }, recovered)).status).toBe(403);
});

test("household shares ledger access, only owners administer, removal revokes the member", async () => {
  const { app, db, auth, body, post } = await household();
  const created = await post("/invites", { label: "Family" });
  expect(created.body.url).toMatch(/^https:\/\/home.example\/app\/invite#[\w-]{43}$/);
  const token = created.body.url.split("#")[1];
  const check = () => send(app, "POST", base + "/invites/check", { token });
  expect((await check()).body).toEqual({ valid: true, role: "member", expiresAt: created.body.expiresAt, invitedBy: "owner" });
  const accept = (username: string) => send(app, "POST", base + "/invites/accept", { token, ...account, username });
  expect((await accept("owner")).status).toBe(409);
  const joined = await accept("sam");
  expect(joined.body.user.role).toBe("member");
  expect(joined.body.recoveryCodes).toHaveLength(8);
  expect((await accept("another")).status).toBe(404);
  expect((await check()).body).toMatchObject({ valid: false, reason: "used", message: "This invite link was already used. If you used it, log in." });
  const member = bearer(joined.body.token);
  expect((await send(app, "POST", "/api/v1/accounts", { name: "Shared" }, member)).status).toBe(201);
  expect((await send(app, "GET", "/api/v1/accounts", undefined, auth)).body.accounts[0].name).toBe("Shared");
  const listing = await send(app, "GET", base + "/members", undefined, member);
  expect(listing.body.members).toHaveLength(2);
  expect(listing.body).not.toHaveProperty("invites");
  const appToken = await send(app, "POST", "/api/v1/tokens", { name: "App", scope: "full" }, auth);
  const ownerPath = base + "/members/" + body.user.id;
  for (const credential of [member, bearer(appToken.body.token)]) {
    for (const [method, url] of [["GET", "/api/v1/tokens"], ["POST", base + "/invites"],
      ["DELETE", base + "/invites/" + created.body.id], ["DELETE", ownerPath]] as const) {
      expect(await send(app, method, url, undefined, credential)).toMatchObject({ status: 403, body: { code: "forbidden" } });
    }
  }
  expect((await send(app, "DELETE", ownerPath, undefined, auth)).body.code).toBe("last_owner");
  expect((await send(app, "DELETE", base + "/members/" + joined.body.user.id, undefined, auth)).status).toBe(200);
  expect((await send(app, "GET", "/api/v1/accounts", undefined, member)).status).toBe(401);
  expect(db.select().from(schema.recoveryCodes).all()).toHaveLength(8);
});

test("pending invites can expire or be revoked and never disclose the link again", async () => {
  const { app, db, auth, post } = await household();
  expect((await post("/invites", { expiresInDays: 31 })).status).toBe(400);
  for (const expire of [false, true]) {
    const { body } = await post("/invites", { role: "owner" });
    const listing = await send(app, "GET", base + "/members", undefined, auth);
    expect(listing.body.invites).toEqual([{ id: body.id, role: "owner", label: null, expiresAt: body.expiresAt }]);
    if (expire) db.update(schema.invites).set({ expiresAt: 1 }).run();
    else expect((await send(app, "DELETE", base + "/invites/" + body.id, undefined, auth)).status).toBe(200);
    const token = body.url.split("#")[1];
    const { message } = (await send(app, "POST", base + "/invites/check", { token })).body;
    expect(message).toBe(expire ? "This invite link has expired. Ask for a new one." : "This invite link was cancelled. Ask for a new one.");
    expect(await send(app, "POST", base + "/invites/accept", { token, ...account, username: "sam" })).toMatchObject({ status: 404, body: { error: message } });
    expect((await send(app, "GET", base + "/members", undefined, auth)).body.invites).toEqual([]);
  }
});

test("joining, removing and cancelling an invitation reach other open pages", async () => {
  const { app, db, auth, post } = await household();
  let told = 0;
  onLedgerChange(db, () => { told += 1; });
  const link = async () => (await post("/invites")).body;
  const invite = await link();
  const joined = await send(app, "POST", base + "/invites/accept", { token: invite.url.split("#")[1], ...account, username: "sam" });
  expect(told).toBe(1);
  await send(app, "DELETE", base + "/members/" + joined.body.user.id, undefined, auth);
  expect(told).toBe(2);
  await send(app, "DELETE", base + "/invites/" + (await link()).id, undefined, auth);
  expect(told).toBe(3);
});

test("tokens a restore paused say so until somebody resumes them", async () => {
  const { app, db, auth, body: { user } } = await household();
  await send(app, "POST", "/api/v1/accounts", { name: "Bank" }, auth);
  const accountId = (await send(app, "GET", "/api/v1/accounts", undefined, auth)).body.accounts[0].id;
  const tokens = "/api/v1/tokens";
  const ids = [
    (await send(app, "POST", tokens, { name: "Agent", scope: "full" }, auth)).body.id,
    (await send(app, "POST", tokens + "/expenses", { name: "Chat", userId: user.id, accountIds: [accountId], maxAmountCents: 100 }, auth)).body.id,
    (await send(app, "POST", tokens + "/apps", { name: "App", access: { bills: "read" } }, auth)).body.app.id,
  ];
  for (const table of [schema.apiTokens, schema.expenseTokens, schema.apps]) db.update(table).set({ paused: true }).run();
  db.insert(schema.serverSettings).values({ name: "restored", value: { paused: ids } }).run();
  for (const [index, [path, key]] of ([["", "tokens"], ["/expenses", "tokens"], ["/apps", "apps"]] as const).entries()) {
    const read = async () => (await send(app, "GET", tokens + path, undefined, auth)).body[key][0].pausedByRestore;
    expect(await read(), path).toBe(true);
    for (const paused of [false, true]) await send(app, "PATCH", `${tokens}${path}/${ids[index]}`, { paused }, auth);
    expect(await read(), path).toBe(false);
  }
});

test("challenge storage is bounded per purpose and expired slots are reused", async () => {
  const { db, post } = await household();
  db.transaction(tx => {
    for (let i = 0; i < 512; i++) tx.insert(schema.challenges).values({
      id: crypto.randomUUID(), challenge: String(i), purpose: "login", expiresAt: Date.now() + 60000,
    }).run();
  });
  expect((await post("/passkeys/login/options")).body.code).toBe("challenge_limit");
  expect((await post("/passkeys/register/options")).status).toBe(200);
  db.update(schema.challenges).set({ expiresAt: 0 }).where(eq(schema.challenges.challenge, "0")).run();
  expect((await post("/passkeys/login/options")).status).toBe(200);
  expect(db.select().from(schema.challenges).where(eq(schema.challenges.purpose, "login")).all()).toHaveLength(512);
});

function authenticator() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const id = randomBytes(32);
  const encoded = id.toString("base64url");
  const key = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(x!, "base64url")], [-3, Buffer.from(y!, "base64url")],
  ]));
  const sha = (data: string | Buffer) => createHash("sha256").update(data).digest();
  const rp = sha("home.example");
  const credential = { id: encoded, rawId: encoded, type: "public-key", clientExtensionResults: {} };
  const client = (challenge: string, type: string) => Buffer.from(JSON.stringify({ challenge, type, origin }));
  return {
    register(challenge: string) {
      const authData = Buffer.concat([rp, Buffer.from([0x45, 0, 0, 0, 0]), Buffer.alloc(16), Buffer.from([0, id.length]), id, key]);
      const attestation = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, string>>([
        ["fmt", "none"], ["attStmt", new Map()], ["authData", authData],
      ]));
      return { ...credential, response: { clientDataJSON: client(challenge, "webauthn.create").toString("base64url"),
        attestationObject: Buffer.from(attestation).toString("base64url") } };
    },
    login(challenge: string, counter: number, flags = 5) {
      const data = client(challenge, "webauthn.get");
      const authData = Buffer.concat([rp, Buffer.from([flags, 0, 0, 0, counter])]);
      const signature = sign("sha256", Buffer.concat([authData, sha(data)]), privateKey);
      return { ...credential, response: { clientDataJSON: data.toString("base64url"),
        authenticatorData: authData.toString("base64url"), signature: signature.toString("base64url") } };
    },
  };
}

test("discoverable WebAuthn verifies signatures, UV, single use and counters, and guards the last factor", async () => {
  const { app, db, auth, post, body } = await household();
  const device = authenticator();
  const { body: registration } = await post("/passkeys/register/options");
  expect(registration.options.rp.id).toBe("home.example");
  expect(registration.options.authenticatorSelection.userVerification).toBe("required");
  const request = { challengeId: registration.challengeId, response: device.register(registration.options.challenge) };
  const saved = await post("/passkeys/register/verify", request);
  expect(saved.status).toBe(201);
  expect((await post("/passkeys/register/verify", request)).status).toBe(401);
  const login = async (counter: number, flags = 5) => {
    const { body: { options, challengeId } } = await send(app, "POST", base + "/passkeys/login/options", {});
    expect(options.userVerification).toBe("required");
    const response = device.login(options.challenge, counter, flags);
    return () => send(app, "POST", base + "/passkeys/login/verify", { challengeId, response });
  };
  expect((await (await login(1, 1))()).status).toBe(401);
  const attempt = await login(2);
  const signedIn = await attempt();
  expect(signedIn.body.user).toEqual(body.user);
  expect(signedIn.headers.get("set-cookie")).toContain("HttpOnly");
  expect((await attempt()).status).toBe(401);
  expect((await (await login(1))()).status).toBe(401);
  const path = base + "/passkeys/" + saved.body.id;
  expect((await send(app, "PATCH", path, { name: "Phone" }, auth)).body.name).toBe("Phone");
  db.update(schema.users).set({ passwordHash: null }).run();
  expect((await send(app, "DELETE", path, undefined, auth)).body.code).toBe("last_factor");
  expect((await post("/password", { newPassword: "replacement password" })).status).toBe(200);
  expect((await send(app, "DELETE", path, undefined, auth)).status).toBe(200);
});

test("passkeys use the configured origin or a matching secure Host, with loopback for development", async () => {
  const { app } = testApp({ requireAuth: true });
  const options = (host: string, origin: string) =>
    send(app, "POST", base + "/passkeys/login/options", {}, { host, origin });
  expect((await options("localhost:5173", "http://localhost:5173")).body.options.rpId).toBe("localhost");
  expect((await options("home.example", origin)).body.options.rpId).toBe("home.example");
  expect((await options("home.example", "http://home.example")).status).toBe(400);
  expect((await options("home.example", "https://other.example")).status).toBe(403);
  const configured = testApp({ requireAuth: true, publicUrl: origin });
  expect((await send(configured.app, "POST", base + "/passkeys/login/options", {}, {
    host: "internal", origin,
  })).body.options.rpId).toBe("home.example");
});

test("concurrent setup creates one owner and disabled logins cannot resume, recover or sign in", async () => {
  const { app, db } = testApp({ requireAuth: true });
  const responses = await Promise.all(["sam", "alex"].map(username =>
    send(app, "POST", base + "/setup", { ...account, username })));
  expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
  const { user, token, recoveryCodes } = responses.find(r => r.status === 201)!.body;
  expect(db.select().from(schema.users).all()).toHaveLength(1);
  db.update(schema.users).set({ disabled: true }).run();
  expect((await send(app, "GET", base + "/me", undefined, bearer(token))).status).toBe(401);
  expect((await send(app, "POST", base + "/login", { ...account, username: user.username })).status).toBe(401);
  expect((await send(app, "POST", base + "/recovery/login", { username: user.username, code: recoveryCodes[0] })).status).toBe(401);
});

test("an owner invitation grants administration and a password change affects only that user", async () => {
  const { app, auth, post, body } = await household();
  const invite = await post("/invites", { role: "owner" });
  const input = { ...account, username: "sam" };
  const accepted = await send(app, "POST", base + "/invites/accept", { token: invite.body.url.split("#")[1], ...input });
  const other = bearer(accepted.body.token);
  const login = await send(app, "POST", base + "/login", input);
  expect((await send(app, "GET", "/api/v1/tokens", undefined, other)).status).toBe(200);
  expect((await send(app, "POST", base + "/password", {
    currentPassword: input.password, newPassword: "new password",
  }, other)).status).toBe(200);
  expect((await send(app, "GET", base + "/me", undefined, bearer(login.body.token))).status).toBe(401);
  expect((await send(app, "GET", base + "/me", undefined, auth)).body).toEqual(body.user);
  expect((await send(app, "DELETE", base + "/members/" + body.user.id, undefined, auth)).status).toBe(200);
  expect((await send(app, "GET", base + "/me", undefined, other)).status).toBe(200);
});

test("registration challenges belong to one session and reject expired attempts", async () => {
  const { app, db, post } = await household();
  const second = await send(app, "POST", base + "/login", account);
  const { body: registration } = await post("/passkeys/register/options");
  const input = { challengeId: registration.challengeId, response: authenticator().register(registration.options.challenge) };
  const path = "/passkeys/register/verify";
  expect((await send(app, "POST", base + path, input, bearer(second.body.token))).status).toBe(401);
  db.update(schema.challenges).set({ expiresAt: 0 }).run();
  expect((await post(path, input)).status).toBe(401);
  expect(db.select().from(schema.passkeys).all()).toHaveLength(0);
});

test("public sign-in and invitation endpoints limit repeated requests", async () => {
  const { app } = testApp({ requireAuth: true });
  for (const [method, path] of [["POST", "/passkeys/login/options"], ["POST", "/recovery/login"], ["POST", "/invites/check"]] as const) {
    const attempt = () => send(app, method, base + path, method === "POST" ? {} : undefined);
    for (let i = 0; i < 20; i++) expect((await attempt()).status).not.toBe(429);
    expect((await attempt()).status).toBe(429);
  }
});

test("reverse proxy with rewritten Host accepts matching X-Forwarded-Host and Origin", async () => {
  const { app } = testApp({ requireAuth: true, trustProxy: false });
  const headers = {
    host: "worthnook:8787",
    "x-forwarded-host": "money.example.com",
    origin: "https://money.example.com",
  };
  const setup = await send(app, "POST", base + "/setup", account, headers);
  expect(setup.status).toBe(201);
  const evil = await send(app, "POST", base + "/login", account, {
    ...headers,
    origin: "https://evil.example.com",
  });
  expect(evil.status).toBe(403);
  const login = await send(app, "POST", base + "/login", account, headers);
  expect(login.status).toBe(200);
});
