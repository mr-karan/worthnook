import { afterEach, expect, test, vi } from "vitest";

import { sendNewAlerts } from "../alerts/send.ts";
import { createApp } from "../app.ts";
import type { BackupStatus } from "../backup/scheduler.ts";
import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { log } from "../log.ts";
import { ownerConfig } from "../server_settings.ts";
import { send, testApp, testConfig } from "../test_support.ts";

afterEach(() => { vi.unstubAllGlobals(); });

const path = "/api/v1/auth/server";
const assistant = path + "/assistant";
const SERVER_KEY = "server-secret";
const OWN_KEY = "typed-secret";
const bearer = (token: string) => ({ authorization: "Bearer " + token });

interface Sent { url: string; key: string | null; body: Record<string, any> }

/** An OpenAI-compatible provider that records what reached it. */
function provider(finish = "stop", status = 200) {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ url: String(url), key: new Headers(init.headers).get("authorization"), body });
    if (status !== 200) return Response.json({ error: { message: "Insufficient credits" } }, { status });
    if (!body.stream) return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
    const chunk = (delta: object, finish_reason: string | null) =>
      `data: ${JSON.stringify({ id: "1", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    return new Response(chunk({ role: "assistant", content: "OK" }, null) + chunk({}, finish) + "data: [DONE]\n\n",
      { headers: { "content-type": "text/event-stream" } });
  });
  return sent;
}

async function household(overrides: Parameters<typeof testApp>[0] = {}) {
  const { app, db } = testApp({
    requireAuth: true, ai: { enabled: true }, modelBaseUrl: "https://openrouter.ai/api/v1", modelApiKey: SERVER_KEY, ...overrides,
  });
  const auth = bearer((await send(app, "POST", "/api/v1/auth/setup", { username: "owner", password: "fixture passphrase" })).body.token);
  const get = async () => (await send(app, "GET", path, undefined, auth)).body.assistant;
  const save = async (change: object) => {
    const { apiKey: _, ready: __, ...current } = await get();
    const { status, body } = await send(app, "PUT", assistant, { ...current, ...change }, auth);
    return { status, body: body.assistant };
  };
  return { app, db, auth, get, save };
}
const own = { baseUrl: "https://other.example/v1/", askModel: "strong", parseModel: "fast" };

test("the server's key goes only to the server's address, and a saved key only to the address it came with", async () => {
  const sent = provider();
  const { app, auth, save } = await household();
  const check = async () => {
    sent.length = 0;
    expect((await send(app, "POST", assistant + "/test", {}, auth)).body).toEqual({ askError: null, parseError: null });
    return new Set(sent.map(({ url, key }) => new URL(url).host + " " + key));
  };
  expect(await check()).toEqual(new Set(["openrouter.ai Bearer " + SERVER_KEY]));

  expect((await save(own)).body).toMatchObject({ apiKey: "none", ready: true, baseUrl: "https://other.example/v1" });
  expect([...await check()].every(line => line.startsWith("other.example") && !line.includes("secret"))).toBe(true);

  await save({ apiKey: OWN_KEY });
  expect(await check()).toEqual(new Set(["other.example Bearer " + OWN_KEY]));
  // Saving again without the key keeps it.
  await save({ answerTokens: 2000 });
  expect(await check()).toEqual(new Set(["other.example Bearer " + OWN_KEY]));

  await save({ baseUrl: "https://third.example/v1" });
  expect([...await check()].some(line => line.includes("secret"))).toBe(false);
  await save({ baseUrl: "", askModel: "", parseModel: "" });
  expect(await check()).toEqual(new Set(["openrouter.ai Bearer " + SERVER_KEY]));
});

test("saved models and the answer limit reach the provider, under the name it accepts", async () => {
  const sent = provider();
  const { app, auth, save } = await household();
  await save({ ...own, answerTokens: 1234 });
  await send(app, "POST", assistant + "/test", {}, auth);
  const calls = () => Object.fromEntries(sent.map(({ body }) => [body.stream ? "ask" : "parse", body]));
  expect(calls().ask).toMatchObject({ model: "strong", max_tokens: 1234 });
  expect(calls().parse).toMatchObject({ model: "fast", max_tokens: 2048 });

  sent.length = 0;
  await save({ baseUrl: "https://api.openai.com/v1" });
  await send(app, "POST", assistant + "/test", {}, auth);
  expect(calls().ask).toMatchObject({ max_completion_tokens: 1234 });
  expect(calls().parse).toMatchObject({ max_completion_tokens: 2048 });
  expect(sent.some(({ body }) => "max_tokens" in body)).toBe(false);
});

test("the test reports each model's failure, and an answer that hits the limit says so", async () => {
  const { app, auth } = await household();
  provider("stop", 402);
  const refused = (await send(app, "POST", assistant + "/test", {}, auth)).body;
  expect(refused.askError).toContain("Insufficient credits");
  expect(refused.parseError).toContain("Insufficient credits");
  provider("length");
  expect((await send(app, "POST", assistant + "/test", {}, auth)).body.askError).toContain("limit of 8000 tokens");
});

test("the key never comes back, and the change history does not record it", async () => {
  const { app, db, auth, save } = await household();
  expect((await save({ apiKey: OWN_KEY })).body.apiKey).toBe("saved");
  for (const read of [path, "/api/v1/auth/status", "/api/v1/bootstrap", "/api/v1/settings", "/api/v1/changes"]) {
    expect(JSON.stringify((await send(app, "GET", read, undefined, auth)).body), read).not.toContain("secret");
  }
  expect(JSON.stringify(db.select().from(schema.changes).all())).not.toContain(OWN_KEY);
  expect((await save({ apiKey: null })).body.apiKey).toBe("server");
});

test("saving turns the assistant on and off at once, for the app and for agents", async () => {
  const { app, auth, get, save } = await household({ ai: { enabled: false }, modelApiKey: undefined });
  const on = async () => (await send(app, "GET", "/api/v1/auth/status", undefined, auth)).body.aiEnabled;
  const tools = async () => {
    const res = await app.request("/api/v1/mcp", {
      method: "POST", headers: { ...auth, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    return (await res.text()).includes('"parse_expense"');
  };
  expect(await get()).toMatchObject({ ready: false, apiKey: "none" });
  expect([await on(), await tools()]).toEqual([false, false]);
  // The switch is off until there is a key, and cannot be on without one.
  expect((await get()).enabled).toBe(false);
  expect((await save({ enabled: true })).status).toBe(422);
  await save({ enabled: true, apiKey: OWN_KEY });
  expect([await on(), await tools()]).toEqual([true, true]);
  expect((await save({ apiKey: null })).body).toMatchObject({ enabled: false, apiKey: "none" });
  await save({ enabled: true, apiKey: OWN_KEY });
  await save({ enabled: false });
  expect([await on(), await tools()]).toEqual([false, false]);
  expect((await send(app, "POST", "/api/v1/ai/ask", { messages: [{ role: "user", content: "x" }] }, auth)).status).toBe(503);
  expect((await send(app, "POST", assistant + "/test", {}, auth)).status).toBe(409);
});

test("bad settings are refused and nothing is saved", async () => {
  const { get, save } = await household();
  const before = await get();
  for (const change of [
    { baseUrl: "ftp://x.example" }, { baseUrl: "nonsense" }, { baseUrl: "https://me:pw@x.example/v1" }, { answerTokens: 1 },
    { answerTokens: 1.5 }, { timeoutSeconds: 0 }, { parseEffort: "huge" }, { apiKey: "" }, { extra: true },
  ]) expect((await save(change)).status, JSON.stringify(change)).toBe(400);
  expect((await save({ baseUrl: "https://other.example/v1", askModel: "" })).status).toBe(422);
  expect(await get()).toEqual(before);
});

test("only an owner's own login reaches the settings", async () => {
  const { app, auth, get } = await household();
  const invite = (await send(app, "POST", "/api/v1/auth/invites", {}, auth)).body.url.split("#")[1];
  const member = bearer((await send(app, "POST", "/api/v1/auth/invites/accept", { token: invite, username: "member", password: "fixture passphrase" })).body.token);
  const agent = bearer((await send(app, "POST", "/api/v1/tokens", { name: "Agent", scope: "full" }, auth)).body.token);
  const { apiKey: _, ready: __, ...body } = await get();
  for (const who of [member, agent]) {
    expect((await send(app, "GET", path, undefined, who)).status).toBe(403);
    expect((await send(app, "PUT", assistant, body, who)).status).toBe(403);
    expect((await send(app, "POST", assistant + "/test", {}, who)).status).toBe(403);
  }
  expect((await send(app, "PUT", assistant, body)).status).toBe(401);
  expect((await get()).enabled).toBe(true);

  const open = testApp({ requireAuth: false });
  expect((await send(open.app, "PUT", assistant, body)).status).toBe(401);
});

test("the demo keeps its own settings, whoever is signed in", async () => {
  const sent = provider();
  const { app, db, auth } = await household({ demo: { username: "dev", password: "devpassword" } });
  expect((await send(app, "GET", path, undefined, auth)).status).toBe(403);
  expect((await send(app, "PUT", assistant, {}, auth)).status).toBe(403);
  expect((await send(app, "POST", assistant + "/test", {}, auth)).status).toBe(403);
  // Even a row that got there another way changes nothing.
  db.insert(schema.serverSettings).values({ name: "assistant", value: { enabled: true, baseUrl: "https://other.example/v1" } }).run();
  const answer = await app.request("/api/v1/ai/ask", {
    method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  await answer.text();
  expect(sent.map(call => new URL(call.url).host)).toEqual(["openrouter.ai"]);
});

test("timeout, thinking and request limits work from the app", async () => {
  const sent = provider();
  const { app, auth, get, save } = await household();
  await save({ parseEffort: "low", perMinute: 2, atOnce: 3, timeoutSeconds: 20 });
  expect(await get()).toMatchObject({ parseEffort: "low", perMinute: 2, atOnce: 3, timeoutSeconds: 20 });
  await send(app, "POST", assistant + "/test", {}, auth);
  expect(sent.find(({ body }) => !body.stream)!.body.reasoning).toEqual({ effort: "low" });
  const draft = () => send(app, "POST", "/api/v1/ai/parse", { text: "" }, auth);
  expect([(await draft()).status, (await draft()).status, (await draft()).status]).toEqual([400, 400, 429]);
  await save({ perMinute: 0 });
  expect((await draft()).status).toBe(400);
});

const TOKEN = "123456:bot-secret";

/** Telegram, answering with whoever wrote to the bot. */
function telegram(chats: number[] = [], status = 200) {
  const sent: { method: string; token: string; body: Record<string, any> }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const [, token, method] = /bot([^/]+)\/(\w+)$/.exec(url)!;
    sent.push({ method: method!, token: token!, body: JSON.parse(String(init.body)) });
    return Response.json({ ok: status === 200, result: method === "getUpdates" ? chats.map(id => ({ message: { chat: { id } } })) : {} }, { status });
  });
  return sent;
}

test("alerts need only a token: the chat is found, and the test message reaches it", async () => {
  const { app, db, auth } = await household();
  const put = (body: object) => send(app, "PUT", path + "/alerts", { enabled: true, chatId: "", ...body }, auth);
  expect(await put({})).toMatchObject({ status: 422, body: { code: "bot_token_required" } });
  telegram();
  expect(await put({ botToken: TOKEN })).toMatchObject({ status: 422, body: { code: "no_chat" } });
  telegram([], 401);
  expect(await put({ botToken: TOKEN })).toMatchObject({ status: 422, body: { code: "telegram_refused" } });
  expect((await send(app, "GET", path, undefined, auth)).body.alerts).toEqual({ enabled: false, botToken: "none", chatId: "" });

  db.insert(schema.sentAlerts).values({ id: "old" }).run();
  const sent = telegram([11, 22]);
  const saved = await put({ botToken: TOKEN });
  expect(saved.body.alerts).toEqual({ enabled: true, botToken: "saved", chatId: "22" });
  expect(JSON.stringify(saved.body)).not.toContain(TOKEN);
  expect(db.select().from(schema.sentAlerts).all()).toEqual([]);
  expect((await send(app, "POST", path + "/alerts/test", {}, auth)).body).toEqual({ error: null });
  expect(sent.at(-1)).toMatchObject({ method: "sendMessage", token: TOKEN, body: { chat_id: "22" } });

  await put({ enabled: false, chatId: "22" });
  expect((await send(app, "POST", path + "/alerts/test", {}, auth)).status).toBe(409);
});

test("alerts set on the server show in the app and can be turned off there", async () => {
  const sent = telegram();
  const { app, db, auth } = await household({ telegram: { botToken: TOKEN, chatId: "7" } });
  expect((await send(app, "GET", path, undefined, auth)).body.alerts).toEqual({ enabled: true, botToken: "server", chatId: "7" });
  const config = testConfig({ telegram: { botToken: TOKEN, chatId: "7" } });
  db.insert(schema.accounts).values({ id: "bank", name: "Bank" }).run();
  db.insert(schema.recurrences).values({ id: "rent", name: "Rent", amountCents: -100, accountId: "bank", cadence: "monthly", nextDueDate: "2020-01-01", anchorDay: 1 }).run();
  const noon = new Date("2026-12-06T12:00:00Z");
  await send(app, "PUT", path + "/alerts", { enabled: false, chatId: "7" }, auth);
  await sendNewAlerts(db, ownerConfig(db, config), noon);
  expect(sent).toEqual([]);
  await send(app, "PUT", path + "/alerts", { enabled: true, chatId: "7" }, auth);
  await sendNewAlerts(db, ownerConfig(db, config), noon);
  expect(sent.map(call => call.method)).toEqual(["sendMessage"]);
});

test("a new backup schedule takes effect at once", async () => {
  let changed = 0;
  const db = migratedTestDb();
  const config = testConfig({ requireAuth: true, backup: { dir: "/nowhere", intervalHours: 24, keep: 14 } });
  const app = createApp({ db, config, onBackupsChanged: () => { changed += 1; } });
  const auth = bearer((await send(app, "POST", "/api/v1/auth/setup", { username: "owner", password: "fixture passphrase" })).body.token);
  expect((await send(app, "GET", path, undefined, auth)).body.backups).toEqual({ intervalHours: 24, keep: 14, lastAt: null });
  expect((await send(app, "PUT", path + "/backups", { intervalHours: 6, keep: 30 }, auth)).body.backups).toMatchObject({ intervalHours: 6, keep: 30 });
  expect(ownerConfig(db, config).backup).toEqual({ dir: "/nowhere", intervalHours: 6, keep: 30 });
  expect(changed).toBe(1);
  for (const body of [{ intervalHours: 169, keep: 1 }, { intervalHours: 1, keep: 0 }]) {
    expect((await send(app, "PUT", path + "/backups", body, auth)).status).toBe(400);
  }
  expect(changed).toBe(1);
});

test("a failed backup shows in Settings and is sent once as an alert, until one works", async () => {
  const sent = telegram();
  const db = migratedTestDb();
  const config = testConfig({ requireAuth: true, telegram: { botToken: TOKEN, chatId: "7" } });
  const backupStatus: BackupStatus = { failure: { at: 5, reason: "The server's disk is full." } };
  const app = createApp({ db, config, backupStatus });
  const auth = bearer((await send(app, "POST", "/api/v1/auth/setup", { username: "owner", password: "fixture passphrase" })).body.token);
  expect((await send(app, "GET", path, undefined, auth)).body.backups.failure).toEqual(backupStatus.failure);
  const alerts = () => backupStatus.failure ? [{ id: "backup:failed", text: "Backups failed." }] : [];
  const noon = new Date("2026-12-06T12:00:00Z");
  await sendNewAlerts(db, config, noon, alerts());
  await sendNewAlerts(db, config, noon, alerts());
  expect(sent).toHaveLength(1);
  backupStatus.failure = null;
  await sendNewAlerts(db, config, noon, alerts());
  expect((await send(app, "GET", path, undefined, auth)).body.backups).not.toHaveProperty("failure");
  expect(db.select().from(schema.sentAlerts).all()).toEqual([]);
});

test("a key saved in the app never reaches a log line", async () => {
  provider();
  const { save } = await household();
  await save({ apiKey: OWN_KEY });
  const line = vi.spyOn(console, "log").mockImplementation(() => {});
  log.info("provider_said", { note: `bad key ${OWN_KEY}` });
  expect(line.mock.calls[0]![0]).toContain("bad key [redacted]");
  line.mockRestore();
});
