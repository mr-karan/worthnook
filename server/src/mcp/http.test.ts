import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, test } from "vitest";

import type { AppEnv } from "../app.ts";
import { createKey, revokeKey } from "../auth/keys.ts";
import { setUserPassword } from "../auth/users.ts";
import { accounts, authApiKeys } from "../db/schema.ts";
import { clientAddress, rateLimit } from "../middleware/rate_limit.ts";
import { INTERNAL_CALLER_ADDRESS } from "../request_env.ts";
import { MCP_BODY_LIMIT } from "./http.ts";
import { MODERN_PROTOCOL_VERSION, PROTOCOL_VERSION } from "./protocol.ts";
import { startTestServer, TEST_ORIGIN } from "./test_server.ts";

let fixture: Awaited<ReturnType<typeof startTestServer>>;
beforeAll(async () => { fixture = await startTestServer(); });
afterAll(async () => { await fixture?.close(); });
const metadata = {
  "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
};
const modern = (method = "tools/list", params: Record<string, unknown> = {}) =>
  ({ jsonrpc: "2.0", id: 7, method, params: { ...params, _meta: metadata } });
const legacy = (method = "tools/list", params: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id: 7, method, params });
const headers = () => ({ authorization: `Bearer ${fixture.first.secret}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "tools/list" });
function post(body: unknown = modern(), changes: Record<string, string | undefined> = {}, method = "POST") {
  const outgoing = new Headers(headers());
  for (const [name, value] of Object.entries(changes)) value === undefined ? outgoing.delete(name) : outgoing.set(name, value);
  return fetch(`${fixture.base}/mcp`, { method, headers: outgoing, body: method === "POST" ? typeof body === "string" ? body : JSON.stringify(body) : undefined });
}
async function wireError(response: Response, status: number, code: number) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(response.headers.get("access-control-allow-origin")).not.toBe("*");
  expect(response.headers.get("mcp-session-id")).toBeNull();
  const body: unknown = await response.json();
  expect(body).toMatchObject({ jsonrpc: "2.0", error: { code, message: expect.any(String) } });
  expect(body).not.toHaveProperty("code");
  return body;
}

test("the mounted endpoint refuses foreign, opaque and malformed origins before authentication", async () => {
  for (const origin of ["null", "https://foreign.example", "not-an-origin", `${TEST_ORIGIN}/`, "https://worthnook.example.test@foreign.example"]) {
    await wireError(await post(modern(), { origin, authorization: undefined }), 403, -32000);
  }
  const trusted = await post(modern(), { origin: TEST_ORIGIN });
  expect(trusted.status).toBe(200);
  expect(trusted.headers.get("access-control-allow-origin")).toBe(TEST_ORIGIN);
  expect(trusted.headers.get("access-control-allow-credentials")).toBeNull();
  expect(trusted.headers.get("vary")).toContain("Origin");
  const native = await post();
  expect(native.status).toBe(200);
  expect(native.headers.get("access-control-allow-origin")).toBeNull();
});

test("preflight has its own restrictive CORS policy", async () => {
  const response = await post(undefined, { authorization: undefined, origin: TEST_ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "Authorization, Content-Type, Mcp-Name" }, "OPTIONS");
  expect(response.status).toBe(204);
  expect(await response.text()).toBe("");
  expect(response.headers.get("access-control-allow-origin")).toBe(TEST_ORIGIN);
  expect(response.headers.get("access-control-allow-methods")).toBe("POST");
  expect(response.headers.get("cache-control")).toBe("no-store");
  await wireError(await post(undefined, { origin: "https://foreign.example", "access-control-request-method": "POST" }, "OPTIONS"), 403, -32000);
  await wireError(await post(undefined, { origin: TEST_ORIGIN, "access-control-request-method": "DELETE" }, "OPTIONS"), 403, -32000);
  await wireError(await post(undefined, { origin: TEST_ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "x-api-key" }, "OPTIONS"), 403, -32000);
});

test("only one live user-owned Bearer credential grants local catalog access", async () => {
  for (const authorization of [undefined, "Bearer", "Basic fixture", "Bearer unknown-fixture", `Bearer ${fixture.first.secret}, Bearer ${fixture.second.secret}`, `Bearer ${fixture.first.secret} ${fixture.second.secret}`]) {
    const response = await post(modern(), { authorization });
    await wireError(response, 401, -32000);
    expect(response.headers.get("www-authenticate")).toBe(`Bearer realm="worthnook-mcp", resource_metadata="${TEST_ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  }
  await wireError(await post(modern("tools/call", { name: "get_statement_schema", arguments: {} }), { authorization: undefined, "x-api-key": fixture.first.secret, "mcp-method": "tools/call", "mcp-name": "get_statement_schema" }), 401, -32000);
  for (const kind of ["revoked", "expired"] as const) {
    const credential = await createKey(fixture.web, "first", { name: kind, scopes: ["read"] });
    expect((await post(modern(), { authorization: `Bearer ${credential.secret}` })).status).toBe(200);
    if (kind === "revoked") await revokeKey(fixture.web, fixture.db, "first", credential.key.id);
    else fixture.db.update(authApiKeys).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authApiKeys.id, credential.key.id)).run();
    for (const message of [modern(), modern("tools/call", { name: "get_statement_schema", arguments: {} })]) {
      await wireError(await post(message, { authorization: `Bearer ${credential.secret}`, "mcp-method": message.method, ...("name" in message.params ? { "mcp-name": String(message.params.name) } : {}) }), 401, -32000);
    }
  }
});

test("JSON, accept, body limits and strict JSON-RPC errors survive all application middleware", async () => {
  await wireError(await post("{"), 400, -32700);
  await wireError(await post(modern(), { "content-type": "text/plain" }), 415, -32600);
  for (const accept of ["", "text/event-stream", "application/json;q=0, */*;q=1"]) await wireError(await post(modern(), { accept }), 406, -32600);
  expect((await post(modern(), { accept: "application/json" })).status).toBe(200);
  await wireError(await post(" ".repeat(MCP_BODY_LIMIT + 1)), 413, -32600);
  const chunks = new ReadableStream<Uint8Array>({ start(controller) { for (let i = 0; i < 33; i++) controller.enqueue(new Uint8Array(65536).fill(32)); controller.close(); } });
  await wireError(await fetch(`${fixture.base}/mcp`, { method: "POST", headers: headers(), body: chunks }), 413, -32600);
  for (const body of [[], [modern()], null, 1, { jsonrpc: "2.0", id: 7, result: {} }, { ...modern(), extra: true }, { ...modern(), id: null }, { ...modern(), params: [] }]) {
    await wireError(await post(body), 400, -32600);
  }
  expect(await wireError(await post({ ...modern(), surplus: true }), 400, -32600)).toMatchObject({ id: 7 });
  for (const method of ["GET", "DELETE", "PUT"]) {
    const response = await post(undefined, {}, method);
    await wireError(response, 405, -32600);
    expect(response.headers.get("allow")).toBe("POST, OPTIONS");
  }
});

test("modern version, metadata, method and encoded name are checked against each message", async () => {
  for (const changes of [{ "mcp-protocol-version": undefined }, { "mcp-protocol-version": PROTOCOL_VERSION }, { "mcp-method": undefined }, { "mcp-method": "TOOLS/LIST" }]) {
    await wireError(await post(modern(), changes), 400, -32020);
  }
  const unsupported = await wireError(await post(modern(), { "mcp-protocol-version": "1900-01-01" }), 400, -32022);
  expect(unsupported).toMatchObject({ error: { data: { supported: [MODERN_PROTOCOL_VERSION, PROTOCOL_VERSION], requested: "1900-01-01" } } });
  await wireError(await post({ ...modern(), params: {} }), 400, -32020);
  for (const capabilities of [undefined, null, []]) {
    await wireError(await post({ ...modern(), params: { _meta: { ...metadata, "io.modelcontextprotocol/clientCapabilities": capabilities } } }), 400, -32602);
  }
  const call = modern("tools/call", { name: "get_statement_schema", arguments: {} });
  for (const name of [undefined, "get_context", "=?base64?%%%?=", "=?base64?/w==?="]) {
    await wireError(await post(call, { "mcp-method": "tools/call", "mcp-name": name }), 400, -32020);
  }
  const encoded = await post(call, { "mcp-method": "tools/call", "mcp-name": `=?base64?${Buffer.from("get_statement_schema").toString("base64")}?=` });
  expect(encoded.status).toBe(200);
  expect(await encoded.json()).toMatchObject({ result: { resultType: "complete", isError: false, structuredContent: { untrustedData: { lineSchema: { type: "object" } } } } });
  const unicode = modern("prompts/get", { name: "unknown 世界" });
  await wireError(await post(unicode, { "mcp-method": "prompts/get", "mcp-name": `=?base64?${Buffer.from("unknown 世界").toString("base64")}?=` }), 400, -32602);
  await wireError(await post(modern("unknown/method"), { "mcp-method": "unknown/method" }), 404, -32601);
  await wireError(await post(modern("initialize", { protocolVersion: PROTOCOL_VERSION }), { "mcp-method": "initialize" }), 404, -32601);
  const invalid = await post(modern("tools/call", { name: "get_statement_schema", arguments: { reviewedBy: "first" } }), { "mcp-method": "tools/call", "mcp-name": "get_statement_schema" });
  expect(invalid.status).toBe(200);
  expect(await invalid.json()).toMatchObject({ result: { isError: true, structuredContent: { error: "invalid_request" } } });
  await wireError(await post(modern("tools/list", { surplus: true })), 400, -32602);
});

test("legacy HTTP initialization is stateless and never mints a session", async () => {
  const changes = { "mcp-protocol-version": PROTOCOL_VERSION, "mcp-method": undefined };
  const listBeforeInit = await post(legacy(), changes);
  expect(listBeforeInit.status).toBe(200);
  const init = await post(legacy("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } }), { ...changes, "mcp-protocol-version": undefined });
  expect(init.status).toBe(200);
  expect(init.headers.get("mcp-session-id")).toBeNull();
  expect(await init.json()).toMatchObject({ result: { protocolVersion: PROTOCOL_VERSION, capabilities: { tools: {}, prompts: {} } } });
  const notification = await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { ...changes, "mcp-protocol-version": undefined });
  expect(notification.status).toBe(202);
  expect(await notification.text()).toBe("");
  expect(notification.headers.get("mcp-session-id")).toBeNull();
  expect((await post(legacy(), { ...changes, authorization: `Bearer ${fixture.second.secret}` })).status).toBe(200);
  await wireError(await post(legacy(), { ...changes, "mcp-protocol-version": undefined }), 400, -32020);
  await wireError(await post(legacy(), { ...changes, "mcp-protocol-version": "2025-11-25" }), 400, -32022);
  const ignored = await post({ jsonrpc: "2.0", method: "tools/call", params: { name: "get_statement_schema" } }, changes);
  expect(ignored.status).toBe(202);
  expect(await ignored.text()).toBe("");
});

test("notifications never reach inner REST calls or receive JSON-RPC replies", async () => {
  const originalFetch = fixture.app.fetch;
  let innerRequests = 0;
  fixture.app.fetch = (request, bindings, execution) => {
    if (new URL(request.url).pathname.startsWith("/api/v1/")) innerRequests += 1;
    return originalFetch(request, bindings, execution);
  };
  try {
    for (const modernVersion of [false, true]) {
      for (const method of ["notifications/cancelled", "notifications/roots/list_changed", "tools/call"]) {
        const response = await post({ jsonrpc: "2.0", method, params: { name: "get_overview", ...(modernVersion ? { _meta: metadata } : {}) } }, {
          "mcp-protocol-version": modernVersion ? MODERN_PROTOCOL_VERSION : PROTOCOL_VERSION,
          "mcp-method": modernVersion ? method : undefined,
          "mcp-name": modernVersion && method === "tools/call" ? "get_overview" : undefined,
        });
        expect(response.status).toBe(202);
        expect(await response.text()).toBe("");
      }
    }
    expect(innerRequests).toBe(0);
  } finally { fixture.app.fetch = originalFetch; }
});

test("legacy dispatch errors remain readable JSON-RPC responses", async () => {
  const changes = { "mcp-protocol-version": PROTOCOL_VERSION, "mcp-method": undefined };
  await wireError(await post(legacy("unknown/method"), changes), 200, -32601);
  await wireError(await post(legacy("tools/call", { name: "unknown-tool", arguments: {} }), changes), 200, -32602);
});

test("interleaved users and a real cookie retain independent route scopes", async () => {
  const reader = await createKey(fixture.web, "first", { name: "reader", scopes: ["read"] });
  const writer = await createKey(fixture.web, "second", { name: "writer", scopes: ["write"] });
  await setUserPassword(fixture.web, fixture.db, "second", "fixture-password");
  const login = await fetch(`${fixture.base}/api/v1/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin: TEST_ORIGIN }, body: JSON.stringify({ username: "second", password: "fixture-password" }) });
  expect(login.status).toBe(200);
  const cookie = login.headers.getSetCookie().find((line) => line.includes("session_token="))?.split(";")[0];
  if (!cookie) throw new Error("Fixture login did not set a cookie");
  await wireError(await post(modern(), { authorization: undefined, cookie, origin: TEST_ORIGIN }), 401, -32000);
  fixture.db.insert(accounts).values({ id: "scope-bank", name: "Scope bank" }).run();
  const run = (name: string, args: Record<string, unknown>, secret: string) => post(modern("tools/call", { name, arguments: args }), { authorization: `Bearer ${secret}`, cookie, "mcp-method": "tools/call", "mcp-name": name });
  for (let i = 0; i < 3; i++) {
    const results = await Promise.all([
      run("get_overview", {}, reader.secret), run("get_overview", {}, writer.secret),
      run("reconcile_statement", { accountId: "scope-bank", lines: [] }, reader.secret),
      run("reconcile_statement", { accountId: "scope-bank", lines: [] }, writer.secret),
      post(modern(), { authorization: `Bearer ${writer.secret}` }),
    ]);
    const bodies = await Promise.all(results.map((response) => response.json()));
    expect(bodies[0]).toMatchObject({ result: { isError: false } });
    expect(bodies[1]).toMatchObject({ result: { isError: true, structuredContent: { status: 403, untrustedData: { code: "insufficient_scope", requiredScope: "read" } } } });
    expect(bodies[2]).toMatchObject({ result: { isError: true, structuredContent: { status: 403, untrustedData: { requiredScope: "write" } } } });
    expect(bodies[3]).toMatchObject({ result: { isError: false } });
    expect(bodies[4]).toMatchObject({ result: { tools: expect.any(Array) } });
  }
  await revokeKey(fixture.web, fixture.db, "first", reader.key.id);
  await wireError(await run("get_overview", {}, reader.secret), 401, -32000);
  expect((await run("reconcile_statement", { accountId: "scope-bank", lines: [] }, writer.secret)).status).toBe(200);
});

test("the mounted MCP path preserves verified socket addresses for real inner rate-limit buckets", async () => {
  for (const trustProxy of [false, true]) {
    const server = await startTestServer({ trustProxy });
    try {
      const originalFetch = server.app.fetch;
      const addresses: Array<string | undefined> = [];
      const socketProofs: Array<{ original: string | undefined; synthetic: string | undefined }> = [];
      const guard = new Hono<AppEnv>();
      guard.use("*", rateLimit({ max: 1, windowMs: 60_000, bucket: "mcp-proof", trustProxy }));
      guard.all("*", (c) => {
        addresses.push(clientAddress(c, trustProxy));
        return originalFetch(c.req.raw, c.env);
      });
      server.app.fetch = (request, bindings, execution) => {
        if (new URL(request.url).pathname === "/mcp" && bindings && "server" in bindings && bindings.server) {
          socketProofs.push({ original: bindings.server.requestIP(request)?.address, synthetic: bindings.server.requestIP(new Request(request.url))?.address });
        }
        if (new URL(request.url).pathname === "/api/v1/overview" && bindings && INTERNAL_CALLER_ADDRESS in bindings && bindings[INTERNAL_CALLER_ADDRESS]) {
          return guard.fetch(request, bindings);
        }
        return originalFetch(request, bindings, execution);
      };
      const run = (forwarded: string) => fetch(`${server.base}/mcp`, {
        method: "POST", headers: { authorization: `Bearer ${server.first.secret}`, "content-type": "application/json", accept: "application/json", "mcp-protocol-version": PROTOCOL_VERSION, "x-forwarded-for": forwarded, "x-real-ip": forwarded, "x-worthnook-caller-address": forwarded },
        body: JSON.stringify(legacy("tools/call", { name: "get_overview", arguments: {} })),
      }).then((response) => response.json());
      expect(await run("198.51.100.1")).toMatchObject({ result: { isError: false } });
      const second = await run("198.51.100.2");
      if (trustProxy) {
        expect(second).toMatchObject({ result: { isError: false } });
        expect(addresses).toEqual(["198.51.100.1", "198.51.100.2"]);
        expect(await run("198.51.100.1")).toMatchObject({ result: { isError: true, structuredContent: { status: 429 } } });
      } else {
        expect(second).toMatchObject({ result: { isError: true, structuredContent: { status: 429 } } });
        expect(addresses).toEqual(["127.0.0.1"]);
      }
      expect(socketProofs.length).toBeGreaterThanOrEqual(2);
      expect(socketProofs.slice(0, 2)).toEqual([{ original: "127.0.0.1", synthetic: undefined }, { original: "127.0.0.1", synthetic: undefined }]);
    } finally { await server.close(); }
  }
});

// A golden of the wire catalog and prompts: a change to any tool or prompt text must update these hashes on purpose.
test("HTTP serves the published tool and prompt contract byte for byte", async () => {
  const cases = [
    { method: "tools/list", params: {}, hash: "7c8561f909b3a636eb2517efb2c13abba7378d4f2edfaf6767cbff80268f140b" },
    { method: "prompts/list", params: {}, hash: "73f34e5ce163b371dae07166f6ed7288672c475fa7c840fc8ccba01b71c27261" },
    { method: "prompts/get", params: { name: "import-statement" }, hash: "8d6ba2c23bac4a5bbca94a8eb7d87ecd46feff46b9b1b71b722929789ba199f2" },
    { method: "prompts/get", params: { name: "backfill" }, hash: "831ae6939023a43180eeb679a6ef03708bc07b1bf3f768645f26eea4921f6bf2" },
  ];
  for (const item of cases) {
    const response = await post(legacy(item.method, item.params), { "mcp-protocol-version": PROTOCOL_VERSION, "mcp-method": undefined });
    expect(response.status).toBe(200);
    const body = await response.json();
    const wire = JSON.stringify(body);
    expect(wire).not.toContain("external-agent REST workflow");
    if (item.method !== "prompts/list") expect(wire, item.method).toContain("web Import page");
    expect(wire, item.method).not.toContain("does not parse documents");
    expect(createHash("sha256").update(wire).digest("hex"), item.method).toBe(item.hash);
  }
});

test("a committed HTTP write with a lost inner reply requires read-back and runs once", async () => {
  const server = await startTestServer();
  try {
    await fetch(`${server.base}/api/v1/category-groups`, { method: "POST", headers: { "x-api-key": server.first.secret, "content-type": "application/json" }, body: JSON.stringify({ id: "lost-group", name: "Lost group" }) });
    await fetch(`${server.base}/api/v1/categories`, { method: "POST", headers: { "x-api-key": server.first.secret, "content-type": "application/json" }, body: JSON.stringify({ id: "lost-category", name: "Lost category", groupId: "lost-group" }) });
    const originalFetch = server.app.fetch;
    let moves = 0;
    server.app.fetch = async (request, bindings, execution) => {
      const response = await originalFetch(request, bindings, execution);
      if (new URL(request.url).pathname === "/api/v1/budget/move") {
        moves++;
        expect(response.status).toBe(200);
        throw new TypeError("Fixture connection closed after commit");
      }
      return response;
    };
    const response = await fetch(`${server.base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${server.first.secret}`, "content-type": "application/json", accept: "application/json", "mcp-protocol-version": PROTOCOL_VERSION }, body: JSON.stringify(legacy("tools/call", { name: "move_budget", arguments: { month: "2026-09", fromCategoryId: null, toCategoryId: "lost-category", amountCents: 100 } })) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ result: { isError: true, structuredContent: { error: "outcome_unknown", outcome: "unknown", guidance: expect.stringContaining("Do not repeat the write"), untrustedData: { recovery: { kind: "budget_plan", month: "2026-09", toCategoryId: "lost-category" } } } } });
    expect(moves).toBe(1);
    expect(server.sqlite.query("SELECT assigned_cents FROM budgets WHERE category_id = 'lost-category' AND month = '2026-09'").all()).toEqual([{ assigned_cents: 100 }]);
  } finally { await server.close(); }
});
