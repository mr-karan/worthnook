import { eq, sql } from "drizzle-orm";
import { test, expect } from "vitest";
import { createSession, hashToken } from "../auth/sessions.ts";
import { issueToken } from "../auth/tokens.ts";
import { apiTokens, users } from "../db/schema.ts";
import { send, testApp } from "../test_support.ts";

const path = "/api/v1/tokens";
const bearer = (token: string) => ({ authorization: "Bearer " + token });

test.each(["read-only", "full"])("%s API token lifecycle and administration boundaries", async scope => {
  const { app, db } = testApp({ requireAuth: true });
  const userId = db.insert(users).values({ id: crypto.randomUUID(), name: "Test", username: "test", role: "owner" }).returning().get().id;
  const owner = bearer(createSession(db, userId).token);
  const issue = await send(app, "POST", path, { name: "Desktop", scope }, owner);
  expect(issue.status).toBe(201);
  const { id, token, prefix, config } = issue.body;
  const readOnly = scope === "read-only";
  expect(token).toMatch(readOnly ? /^wnk_ro_[\w-]{43}$/ : /^wnk_[\w-]{43}$/);
  expect(token.startsWith(prefix)).toBe(true);
  expect(prefix.length).toBeLessThan(16);
  const endpoint = "/api/v1/mcp" + (readOnly ? "/read-only" : "");
  expect(config.mcpServers.worthnook).toMatchObject({ url: "http://localhost" + endpoint, headers: { Authorization: "Bearer " + token } });
  const stored = db.select().from(apiTokens).get();
  expect(stored?.tokenHash).toBe(hashToken(token));
  expect(JSON.stringify(stored)).not.toContain(token);
  const auth = bearer(token);
  const call = (method: string, url: string, body?: unknown) => send(app, method, url, body, auth);
  expect((await call("GET", "/api/v1/accounts")).status).toBe(200);
  expect((await call("POST", "/api/v1/budget/preview", { month: "2026-09", scenario: { kind: "payday" } })).status).toBe(200);
  expect((await call("POST", "/api/v1/accounts", { name: "Cash" })).status).toBe(readOnly ? 403 : 201);
  for (const url of [path, "/api/v1/auth/me", "/api/v1/auth/status"]) {
    expect((await call("GET", url)).status).toBe(403);
  }
  expect((await call("POST", "/api/v1/auth/logout")).status).toBe(403);
  expect((await call("DELETE", path + "/" + id)).status).toBe(403);
  expect((await call("GET", readOnly ? "/api/v1/mcp" : "/api/v1/mcp/read-only")).status).toBe(403);
  const res = await app.request(endpoint, { method: "POST",
    headers: { ...auth, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_accounts", arguments: {} } }) });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('"accounts"');
  const list = (await send(app, "GET", path, undefined, owner)).body;
  expect(list.tokens).toMatchObject([{ id, lastUsedAt: expect.any(Number), scope, paused: false }]);
  expect(JSON.stringify(list)).not.toContain(token);
  expect(list.tokens[0]).not.toHaveProperty("tokenHash");
  const item = path + "/" + id;
  const patch = (body: unknown) => send(app, "PATCH", item, body, owner);
  expect((await patch({ scope: "full" })).status).toBe(400);
  expect((await patch({ name: "Laptop", paused: true })).body).toMatchObject({ paused: true, name: "Laptop" });
  expect(await call("GET", "/api/v1/accounts")).toMatchObject({ status: 403, body: { code: "token_paused" } });
  await patch({ paused: false });
  expect((await call("GET", "/api/v1/accounts")).status).toBe(200);
  db.update(apiTokens).set({ expiresAt: Date.now() }).where(eq(apiTokens.id, id)).run();
  expect((await call("GET", "/api/v1/accounts")).status).toBe(401);
  db.update(apiTokens).set({ expiresAt: null }).where(eq(apiTokens.id, id)).run();
  expect((await send(app, "DELETE", item, undefined, owner)).status).toBe(200);
  expect((await call("GET", "/api/v1/accounts")).status).toBe(401);
});

test("a token with an access level from a newer version is refused, even on an open server", async () => {
  for (const requireAuth of [true, false]) {
    const { app, db } = testApp({ requireAuth });
    const { token } = issueToken(db, { name: "Newer", scope: "full" });
    db.run(sql`PRAGMA ignore_check_constraints = ON`);
    db.run(sql`UPDATE api_tokens SET scope = 'add-expenses'`);
    for (const [method, url, body] of [["GET", "/api/v1/accounts"], ["POST", "/api/v1/accounts", { name: "Cash" }], ["POST", "/api/v1/mcp", {}], ["POST", "/api/v1/mcp/read-only", {}]] as const) {
      expect((await send(app, method, url, body, bearer(token))).status, `${method} ${url}`).toBe(401);
    }
  }
});

test("token management requires an owner session even on an open server", async () => {
  const { app, db } = testApp();
  const userId = db.insert(users).values({ id: crypto.randomUUID(), name: "Test", username: "test", role: "owner" }).returning().get().id;
  expect((await send(app, "GET", path)).status).toBe(401);
  const read = bearer(createSession(db, userId, undefined, "read-only").token);
  expect((await send(app, "GET", path, undefined, read)).status).toBe(403);
  const owner = bearer(createSession(db, userId).token);
  const input = { name: "Test", scope: "full", expiresAt: Date.now() - 1 };
  expect((await send(app, "POST", path, input, owner)).status).toBe(400);
});

test("pausing an API token blocks updates even on a previously authorized SSE stream", async () => {
  const { app, db } = testApp({ requireAuth: true });
  const userId = db.insert(users).values({ id: crypto.randomUUID(), name: "Test", username: "test", role: "owner" }).returning().get().id;
  const owner = bearer(createSession(db, userId).token);
  const { body: token } = await send(app, "POST", path, { name: "Review", scope: "read-only" }, owner);
  const endpoint = "/api/v1/mcp/read-only";
  const headers = new Headers({ ...bearer(token.token), accept: "application/json, text/event-stream", "content-type": "application/json" });
  const post = (id: number, method: string, params: unknown) => app.request(endpoint, {
    method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const init = await post(1, "initialize", {
    protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "review", version: "1" },
  });
  headers.set("Mcp-Session-Id", init.headers.get("mcp-session-id")!);
  await init.text();
  const stream = await app.request(endpoint, { headers });
  expect(stream.status).toBe(200);
  const subscribe = await post(2, "resources/subscribe", { uri: "worthnook://budget/current" });
  expect(await subscribe.text()).toContain('"result"');
  const reader = stream.body!.getReader();
  await send(app, "PATCH", path + "/" + token.id, { paused: true }, owner);
  await send(app, "POST", "/api/v1/accounts", { name: "Bank" }, owner);
  expect((await reader.read()).done).toBe(true);
});
