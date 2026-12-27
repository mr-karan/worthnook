import { afterEach, expect, test, vi } from "vitest";

import * as schema from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

afterEach(() => { vi.unstubAllGlobals(); });

const path = "/api/v1/auth/ai";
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
  const get = async () => (await send(app, "GET", path, undefined, auth)).body;
  const save = async (change: object) => {
    const { key: _, ready: __, ...current } = await get();
    return send(app, "PUT", path, { ...current, ...change }, auth);
  };
  return { app, db, auth, get, save };
}
const own = { baseUrl: "https://other.example/v1/", askModel: "strong", parseModel: "fast" };

test("the server's key goes only to the server's address, and a saved key only to the address it came with", async () => {
  const sent = provider();
  const { app, auth, save } = await household();
  const check = async () => {
    sent.length = 0;
    expect((await send(app, "POST", path + "/test", {}, auth)).body).toEqual({ askError: null, parseError: null });
    return new Set(sent.map(({ url, key }) => new URL(url).host + " " + key));
  };
  expect(await check()).toEqual(new Set(["openrouter.ai Bearer " + SERVER_KEY]));

  expect((await save(own)).body).toMatchObject({ key: "none", ready: true, baseUrl: "https://other.example/v1" });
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
  await send(app, "POST", path + "/test", {}, auth);
  const calls = () => Object.fromEntries(sent.map(({ body }) => [body.stream ? "ask" : "parse", body]));
  expect(calls().ask).toMatchObject({ model: "strong", max_tokens: 1234 });
  expect(calls().parse).toMatchObject({ model: "fast", max_tokens: 2048 });

  sent.length = 0;
  await save({ baseUrl: "https://api.openai.com/v1" });
  await send(app, "POST", path + "/test", {}, auth);
  expect(calls().ask).toMatchObject({ max_completion_tokens: 1234 });
  expect(calls().parse).toMatchObject({ max_completion_tokens: 2048 });
  expect(sent.some(({ body }) => "max_tokens" in body)).toBe(false);
});

test("the test reports each model's failure, and an answer that hits the limit says so", async () => {
  const { app, auth } = await household();
  provider("stop", 402);
  const refused = (await send(app, "POST", path + "/test", {}, auth)).body;
  expect(refused.askError).toContain("Insufficient credits");
  expect(refused.parseError).toContain("Insufficient credits");
  provider("length");
  expect((await send(app, "POST", path + "/test", {}, auth)).body.askError).toContain("limit of 8000 tokens");
});

test("the key never comes back, and the change history does not record it", async () => {
  const { app, db, auth, save } = await household();
  expect((await save({ apiKey: OWN_KEY })).body.key).toBe("saved");
  for (const read of [path, "/api/v1/auth/status", "/api/v1/bootstrap", "/api/v1/settings", "/api/v1/changes"]) {
    expect(JSON.stringify((await send(app, "GET", read, undefined, auth)).body), read).not.toContain("secret");
  }
  expect(JSON.stringify(db.select().from(schema.changes).all())).not.toContain(OWN_KEY);
  expect((await save({ apiKey: null })).body.key).toBe("server");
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
  expect(await get()).toMatchObject({ ready: false, key: "none" });
  expect([await on(), await tools()]).toEqual([false, false]);
  await save({ apiKey: OWN_KEY });
  expect([await on(), await tools()]).toEqual([true, true]);
  await save({ enabled: false });
  expect([await on(), await tools()]).toEqual([false, false]);
  expect((await send(app, "POST", "/api/v1/ai/ask", { messages: [{ role: "user", content: "x" }] }, auth)).status).toBe(503);
  expect((await send(app, "POST", path + "/test", {}, auth)).status).toBe(409);
});

test("bad settings are refused and nothing is saved", async () => {
  const { get, save } = await household();
  const before = await get();
  for (const change of [
    { baseUrl: "ftp://x.example" }, { baseUrl: "nonsense" }, { baseUrl: "https://me:pw@x.example/v1" }, { answerTokens: 1 },
    { answerTokens: 1.5 }, { apiKey: "" }, { extra: true },
  ]) expect((await save(change)).status, JSON.stringify(change)).toBe(400);
  expect((await save({ baseUrl: "https://other.example/v1", askModel: "" })).status).toBe(422);
  expect(await get()).toEqual(before);
});

test("only an owner's own login reaches the settings", async () => {
  const { app, auth, get } = await household();
  const invite = (await send(app, "POST", "/api/v1/auth/invites", {}, auth)).body.url.split("/").pop();
  const member = bearer((await send(app, "POST", `/api/v1/auth/invites/${invite}/accept`, { username: "member", password: "fixture passphrase" })).body.token);
  const agent = bearer((await send(app, "POST", "/api/v1/tokens", { name: "Agent", scope: "full" }, auth)).body.token);
  const body = { enabled: false, baseUrl: "", askModel: "", parseModel: "", answerTokens: 8000 };
  for (const who of [member, agent]) {
    expect((await send(app, "GET", path, undefined, who)).status).toBe(403);
    expect((await send(app, "PUT", path, body, who)).status).toBe(403);
    expect((await send(app, "POST", path + "/test", {}, who)).status).toBe(403);
  }
  expect((await send(app, "PUT", path, body)).status).toBe(401);
  expect((await get()).enabled).toBe(true);

  const open = testApp({ requireAuth: false });
  expect((await send(open.app, "PUT", path, body)).status).toBe(401);
});

test("the demo keeps its own settings, whoever is signed in", async () => {
  const sent = provider();
  const { app, db, auth } = await household({ demo: { username: "dev", password: "devpassword" } });
  const body = { enabled: true, ...own, answerTokens: 64_000 };
  expect((await send(app, "GET", path, undefined, auth)).status).toBe(403);
  expect((await send(app, "PUT", path, body, auth)).status).toBe(403);
  expect((await send(app, "POST", path + "/test", {}, auth)).status).toBe(403);
  // Even a row that got there another way changes nothing.
  db.insert(schema.aiSettings).values({ id: "household", enabled: true, baseUrl: "https://other.example/v1" }).run();
  const answer = await app.request("/api/v1/ai/ask", {
    method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ messages: [{ role: "user", content: "x" }] }),
  });
  await answer.text();
  expect(sent.map(call => new URL(call.url).host)).toEqual(["openrouter.ai"]);
});
