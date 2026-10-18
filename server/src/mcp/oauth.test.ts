import { createHash, randomBytes, randomUUID } from "node:crypto";

import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createKey } from "../auth/keys.ts";
import { setUserPassword } from "../auth/users.ts";
import { accounts, authOAuthAccessTokens, authOAuthConsents, authOAuthRefreshTokens, authSessions, authVerifications, transactions } from "../db/schema.ts";
import { INTERNAL_OAUTH_ACCESS } from "../request_env.ts";
import { MODERN_PROTOCOL_VERSION } from "./protocol.ts";
import { startTestServer, TEST_ORIGIN } from "./test_server.ts";

type Fixture = Awaited<ReturnType<typeof startTestServer>>;
const RESOURCE = `${TEST_ORIGIN}/mcp`;
const CALLBACK = "http://127.0.0.1:9/callback";
const passwords = { first: randomUUID(), second: randomUUID() };

let fixture: Fixture;
beforeAll(async () => {
  fixture = await startTestServer({ trustProxy: true });
  for (const [id, password] of Object.entries(passwords)) await setUserPassword(fixture.web, fixture.db, id, password);
  fixture.db.insert(accounts).values({ id: "oauth-bank", name: "OAuth bank" }).run();
});
afterAll(async () => { await fixture?.close(); });

let addresses = 0;
const freshAddress = () => {
  const n = ++addresses;
  return `198.18.${n >> 8}.${n & 255}`;
};

function register(body: Record<string, unknown>, address = freshAddress(), base = fixture.base) {
  return fetch(`${base}/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": address },
    body: JSON.stringify(body),
  });
}

const publicClient = (changes: Record<string, unknown> = {}) => ({
  redirect_uris: [CALLBACK],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  client_name: "Fixture assistant",
  scope: "read write offline_access",
  ...changes,
});

async function registerClient(base = fixture.base): Promise<string> {
  const response = await register(publicClient(), freshAddress(), base);
  expect(response.status).toBe(201);
  const body = await response.json() as { client_id: string; client_secret?: string };
  expect(body.client_secret).toBeUndefined();
  return body.client_id;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

interface AuthorizeOptions {
  clientId: string;
  challenge?: string | undefined;
  method?: string;
  scope?: string;
  resource?: string | undefined;
  redirect?: string;
  prompt?: string;
  cookie?: string;
  base?: string;
}

function authorize(options: AuthorizeOptions) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: options.clientId,
    redirect_uri: options.redirect ?? CALLBACK,
    scope: options.scope ?? "read write offline_access",
    state: "fixture-state",
  });
  if (options.challenge !== undefined) {
    query.set("code_challenge", options.challenge);
    query.set("code_challenge_method", options.method ?? "S256");
  }
  if (options.resource !== undefined) query.set("resource", options.resource);
  if (options.prompt) query.set("prompt", options.prompt);
  return fetch(`${options.base ?? fixture.base}/oauth2/authorize?${query}`, {
    redirect: "manual",
    headers: { "x-forwarded-for": freshAddress(), ...(options.cookie ? { cookie: options.cookie } : {}) },
  });
}

function pageQuery(location: string | null, path: "/app/login" | "/app/connect"): string {
  const url = new URL(location ?? "", TEST_ORIGIN);
  expect(`${url.origin}${url.pathname}`).toBe(`${TEST_ORIGIN}${path}`);
  return url.search.slice(1);
}

function browser(cookie?: string): Record<string, string> {
  return { "content-type": "application/json", origin: TEST_ORIGIN, "x-forwarded-for": freshAddress(), ...(cookie ? { cookie } : {}) };
}

function sessionCookie(response: Response): string {
  const cookie = response.headers.getSetCookie().find((line) => line.includes("session_token="))?.split(";")[0];
  if (!cookie) throw new Error("no session cookie was set");
  return cookie;
}

function postJson(path: string, body: unknown, cookie?: string, base = fixture.base) {
  return fetch(`${base}${path}`, { method: "POST", headers: browser(cookie), body: JSON.stringify(body) });
}

async function logIn(username: keyof typeof passwords, oauthQuery?: string, base = fixture.base) {
  const response = await postJson("/api/v1/auth/login", { username, password: passwords[username], ...(oauthQuery ? { oauthQuery } : {}) }, undefined, base);
  expect(response.status).toBe(200);
  return { cookie: sessionCookie(response), body: await response.json() as { next?: string; user?: unknown } };
}

function tokenRequest(form: Record<string, string> | Array<[string, string]>, base = fixture.base) {
  return fetch(`${base}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": freshAddress() },
    body: new URLSearchParams(form),
  });
}

interface Tokens { access_token: string; refresh_token?: string; scope: string; token_type: string }

function callbackCode(next: string): string {
  const url = new URL(next);
  expect(`${url.origin}${url.pathname}`).toBe(CALLBACK);
  expect(url.searchParams.get("state")).toBe("fixture-state");
  expect(url.searchParams.get("iss")).toBe(TEST_ORIGIN);
  const code = url.searchParams.get("code");
  if (!code) throw new Error(`no code in ${url.searchParams.get("error")}`);
  return code;
}

interface Approval { clientId: string; cookie: string; code: string; verifier: string }

async function approve(username: keyof typeof passwords, accepted: string[], again?: { clientId: string; cookie: string }): Promise<Approval> {
  const clientId = again?.clientId ?? await registerClient();
  const { verifier, challenge } = pkce();
  const start = await authorize({ clientId, challenge, resource: RESOURCE });
  expect(start.status).toBe(302);
  const loginQuery = pageQuery(start.headers.get("location"), "/app/login");
  let cookie: string;
  let next: string | undefined;
  if (again) {
    cookie = again.cookie;
    const resumed = await postJson("/api/v1/oauth/continue", { oauthQuery: loginQuery }, cookie);
    expect(resumed.status).toBe(200);
    next = (await resumed.json() as { next: string }).next;
  } else {
    const login = await logIn(username, loginQuery);
    cookie = login.cookie;
    next = login.body.next;
  }
  const decision = await postJson("/api/v1/oauth/consent", { oauthQuery: pageQuery(next ?? null, "/app/connect"), accept: true, scopes: accepted }, cookie);
  expect(decision.status).toBe(200);
  return { clientId, cookie, verifier, code: callbackCode((await decision.json() as { next: string }).next) };
}

function exchange(approval: Pick<Approval, "clientId" | "code" | "verifier">) {
  return tokenRequest({ grant_type: "authorization_code", code: approval.code, redirect_uri: CALLBACK, client_id: approval.clientId, code_verifier: approval.verifier, resource: RESOURCE });
}

async function connect(username: keyof typeof passwords, accepted: string[], again?: { clientId: string; cookie: string }) {
  const approval = await approve(username, accepted, again);
  const exchanged = await exchange(approval);
  expect(exchanged.status).toBe(200);
  return { ...approval, tokens: await exchanged.json() as Tokens };
}

function refresh(clientId: string, token: string | undefined, scope?: string) {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: token ?? "", client_id: clientId, resource: RESOURCE, ...(scope ? { scope } : {}) });
}

async function reapprove(connection: { clientId: string; cookie: string }, accepted: string[]): Promise<Approval> {
  const { verifier, challenge } = pkce();
  const start = await authorize({ clientId: connection.clientId, challenge, scope: accepted.join(" "), resource: RESOURCE, prompt: "consent", cookie: connection.cookie });
  expect(start.status).toBe(302);
  const decision = await postJson("/api/v1/oauth/consent", { oauthQuery: pageQuery(start.headers.get("location"), "/app/connect"), accept: true, scopes: accepted }, connection.cookie);
  expect(decision.status).toBe(200);
  return { ...connection, verifier, code: callbackCode((await decision.json() as { next: string }).next) };
}

function codeRows() {
  return fixture.db.select().from(authVerifications).all().filter((row) => row.value.includes('"type":"authorization_code"')).length;
}

function disconnect(connection: { clientId: string; cookie: string }) {
  return fetch(`${fixture.base}/api/v1/oauth/connections/${encodeURIComponent(connection.clientId)}`, { method: "DELETE", headers: browser(connection.cookie) });
}

async function holdNextCreate(model: "oauthRefreshToken" | "oauthAccessToken" | "verification") {
  const { adapter } = await fixture.web.$context;
  const original = adapter.create;
  const create = original.bind(adapter);
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => { arrive = resolve; });
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  adapter.create = async <T extends Record<string, unknown>, R = T>(input: Parameters<typeof create<T, R>>[0]): Promise<R> => {
    if (input.model === model) {
      adapter.create = original;
      arrive();
      await released;
    }
    return create<T, R>(input);
  };
  return { arrived, release, restore: () => { adapter.create = original; } };
}

function rowsFor(userId: string, clientId: string) {
  return {
    access: fixture.db.select().from(authOAuthAccessTokens).where(and(eq(authOAuthAccessTokens.userId, userId), eq(authOAuthAccessTokens.clientId, clientId))).all().length,
    refresh: fixture.db.select().from(authOAuthRefreshTokens).where(and(eq(authOAuthRefreshTokens.userId, userId), eq(authOAuthRefreshTokens.clientId, clientId))).all().length,
  };
}

const metadata = {
  "io.modelcontextprotocol/protocolVersion": MODERN_PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
};

function callTool(credential: string, name: string, args: Record<string, unknown> = {}, base = fixture.base) {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${credential}`,
      "content-type": "application/json",
      accept: "application/json",
      "mcp-protocol-version": MODERN_PROTOCOL_VERSION,
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: metadata } }),
  });
}

async function toolResult(response: Response) {
  expect(response.status).toBe(200);
  return (await response.json() as { result: { isError: boolean; structuredContent: Record<string, unknown> } }).result;
}

const READ_TOOL = ["get_overview", {}] as const;
const WRITE_TOOL = ["reconcile_statement", { accountId: "oauth-bank", lines: [] }] as const;

describe("discovery", () => {
  test("resource and authorization server metadata name the configured origin, whatever the Host", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const response = await fetch(`${fixture.base}${path}`, { headers: { host: "attacker.example" } });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        resource: RESOURCE,
        authorization_servers: [TEST_ORIGIN],
        scopes_supported: ["read", "write", "offline_access"],
        bearer_methods_supported: ["header"],
        resource_name: "Worthnook",
      });
    }
    const response = await fetch(`${fixture.base}/.well-known/oauth-authorization-server`, { headers: { host: "attacker.example" } });
    expect(response.status).toBe(200);
    const server = await response.json() as Record<string, unknown>;
    expect(server).toMatchObject({
      issuer: TEST_ORIGIN,
      authorization_endpoint: `${TEST_ORIGIN}/oauth2/authorize`,
      token_endpoint: `${TEST_ORIGIN}/oauth2/token`,
      registration_endpoint: `${TEST_ORIGIN}/oauth2/register`,
      revocation_endpoint: `${TEST_ORIGIN}/oauth2/revoke`,
      code_challenge_methods_supported: ["S256"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
    for (const field of ["introspection_endpoint", "userinfo_endpoint", "jwks_uri", "end_session_endpoint"]) expect(server).not.toHaveProperty(field);
  });

  test("every advertised endpoint is mounted and no other library path is reachable", async () => {
    const server = await (await fetch(`${fixture.base}/.well-known/oauth-authorization-server`)).json() as Record<string, unknown>;
    const advertised = Object.entries(server).filter(([field]) => field.endsWith("_endpoint")).map(([, url]) => new URL(String(url)).pathname);
    expect(advertised.sort()).toEqual(["/oauth2/authorize", "/oauth2/register", "/oauth2/revoke", "/oauth2/token"]);
    for (const path of advertised) {
      const response = await fetch(`${fixture.base}${path}`, { method: path === "/oauth2/authorize" ? "GET" : "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" } });
      expect(response.status, path).not.toBe(404);
    }
    const unreachable = [
      ["POST", "/oauth2/introspect"], ["GET", "/oauth2/userinfo"], ["POST", "/oauth2/consent"], ["POST", "/oauth2/continue"],
      ["POST", "/oauth2/create-client"], ["GET", "/oauth2/get-consents"], ["POST", "/oauth2/delete-consent"], ["GET", "/oauth2/public-client"],
      ["GET", "/oauth2/end-session"], ["GET", "/.well-known/openid-configuration"], ["GET", "/.well-known/oauth-authorization-server/oauth"],
      ["GET", "/jwks"], ["POST", "/sign-up/email"], ["POST", "/sign-in/username"], ["POST", "/token"], ["GET", "/api/auth/get-session"],
      ["POST", "/worthnook/active-access-token"], ["POST", "/admin/oauth2/create-client"],
    ] as const;
    for (const [method, path] of unreachable) {
      const response = await fetch(`${fixture.base}${path}`, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
      expect([404, 405], `${method} ${path}`).toContain(response.status);
      expect(response.headers.get("content-type") ?? "", `${method} ${path}`).not.toContain("text/html");
    }
  });
});

describe("registration", () => {
  test("a public client registers with code and refresh grants and no secret", async () => {
    const response = await register(publicClient());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ token_endpoint_auth_method: "none", redirect_uris: [CALLBACK], grant_types: ["authorization_code", "refresh_token"] });
  });

  test("fetch-capable, privileged and malformed registrations are refused before the library sees them", async () => {
    const refused: Array<[Record<string, unknown>, string]> = [
      [publicClient({ jwks_uri: "https://keys.example/jwks" }), "invalid_client_metadata"],
      [publicClient({ jwks: { keys: [] } }), "invalid_client_metadata"],
      [publicClient({ token_endpoint_auth_method: "private_key_jwt" }), "invalid_client_metadata"],
      [publicClient({ backchannel_logout_uri: "https://client.example/logout" }), "invalid_client_metadata"],
      [publicClient({ skip_consent: true }), "invalid_client_metadata"],
      [publicClient({ software_statement: "x.y.z" }), "invalid_client_metadata"],
      [publicClient({ grant_types: ["client_credentials"] }), "invalid_client_metadata"],
      [publicClient({ scope: "read admin" }), "invalid_client_metadata"],
      [publicClient({ redirect_uris: ["http://client.example/callback"] }), "invalid_redirect_uri"],
      [publicClient({ redirect_uris: ["https://client.example/callback#fragment"] }), "invalid_redirect_uri"],
      [publicClient({ redirect_uris: ["javascript:alert(1)"] }), "invalid_redirect_uri"],
      [publicClient({ redirect_uris: [] }), "invalid_redirect_uri"],
    ];
    for (const [body, error] of refused) {
      const response = await register(body);
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toMatchObject({ error });
    }
    const notJson = await fetch(`${fixture.base}/oauth2/register`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": freshAddress() }, body: "{" });
    expect(notJson.status).toBe(400);
  });

  test("registration is rate limited per client address", async () => {
    const address = freshAddress();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await register(publicClient(), address)).status);
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
  });
});

describe("authorization code flow", () => {
  test("a fresh login, consent and S256 exchange give a token that reaches only the MCP", async () => {
    const { tokens } = await connect("first", ["read", "write", "offline_access"]);
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.access_token.startsWith("wnat_")).toBe(true);
    expect(tokens.refresh_token?.startsWith("wnrt_")).toBe(true);
    expect(tokens.scope.split(" ").sort()).toEqual(["offline_access", "read", "write"]);
    expect((await toolResult(await callTool(tokens.access_token, ...READ_TOOL))).isError).toBe(false);
    expect((await toolResult(await callTool(tokens.access_token, ...WRITE_TOOL))).isError).toBe(false);
    for (const headers of [["authorization", `Bearer ${tokens.access_token}`], ["x-api-key", tokens.access_token]] satisfies Array<[string, string]>) {
      expect((await fetch(`${fixture.base}/api/v1/overview`, { headers: [headers] })).status).toBe(401);
    }
  });

  test("a token whose consent no longer holds a ledger scope gets an insufficient_scope challenge naming read and write", async () => {
    const { clientId, tokens } = await connect("first", ["read"]);
    fixture.db.update(authOAuthConsents).set({ scopes: JSON.stringify(["offline_access"]) })
      .where(and(eq(authOAuthConsents.clientId, clientId), eq(authOAuthConsents.userId, "first"))).run();
    const response = await callTool(tokens.access_token, ...READ_TOOL);
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toBe(`Bearer realm="worthnook-mcp", resource_metadata="${TEST_ORIGIN}/.well-known/oauth-protected-resource/mcp", error="insufficient_scope", scope="read write"`);
  });

  test("read and write are independent, and offline_access alone reaches nothing", async () => {
    const reader = (await connect("first", ["read"])).tokens;
    expect(reader.refresh_token).toBeUndefined();
    expect((await toolResult(await callTool(reader.access_token, ...READ_TOOL))).isError).toBe(false);
    expect(await toolResult(await callTool(reader.access_token, ...WRITE_TOOL))).toMatchObject({ isError: true, structuredContent: { status: 403, untrustedData: { code: "insufficient_scope", requiredScope: "write" } } });
    const listed = await fetch(`${fixture.base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${reader.access_token}`, "content-type": "application/json", accept: "application/json", "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "tools/list" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: metadata } }),
    });
    const names = (await listed.json() as { result: { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> } }).result.tools;
    expect(names.map((item) => item.name)).toContain("get_overview");
    expect(names.filter((item) => !item.annotations.readOnlyHint || item.name === WRITE_TOOL[0])).toEqual([]);

    const writer = (await connect("first", ["write"])).tokens;
    expect(await toolResult(await callTool(writer.access_token, ...READ_TOOL))).toMatchObject({ isError: true, structuredContent: { status: 403, untrustedData: { requiredScope: "read" } } });
    expect((await toolResult(await callTool(writer.access_token, ...WRITE_TOOL))).isError).toBe(false);

    const clientId = await registerClient();
    const { challenge } = pkce();
    const start = await authorize({ clientId, challenge, resource: RESOURCE });
    const login = await logIn("first", pageQuery(start.headers.get("location"), "/app/login"));
    const consent = await postJson("/api/v1/oauth/consent", { oauthQuery: pageQuery(login.body.next ?? null, "/app/connect"), accept: true, scopes: ["offline_access"] }, login.cookie);
    expect(consent.status).toBe(400);
    expect(await consent.json()).toMatchObject({ code: "ledger_scope_required" });
  });

  test("PKCE, code reuse, redirect and resource are enforced by the provider", async () => {
    const clientId = await registerClient();
    for (const options of [{ challenge: undefined }, { challenge: "plain-challenge", method: "plain" }]) {
      const response = await authorize({ clientId, resource: RESOURCE, ...options });
      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location") ?? "");
      expect(`${location.origin}${location.pathname}`).toBe(CALLBACK);
      expect(location.searchParams.get("error")).toBe("invalid_request");
    }
    const foreign = await authorize({ clientId, challenge: pkce().challenge, resource: RESOURCE, redirect: "https://attacker.example/cb" });
    expect(new URL(foreign.headers.get("location") ?? "", TEST_ORIGIN).origin).toBe(TEST_ORIGIN);
    const otherResource = await authorize({ clientId, challenge: pkce().challenge, resource: "https://attacker.example/mcp" });
    expect(new URL(otherResource.headers.get("location") ?? "").searchParams.get("error")).toBe("invalid_target");

    const { clientId: connected, code, verifier } = await connect("first", ["read"]);
    const replay = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: connected, code_verifier: verifier, resource: RESOURCE });
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });

    const second = await registerClient();
    const pair = pkce();
    const start = await authorize({ clientId: second, challenge: pair.challenge, resource: RESOURCE });
    const login = await logIn("first", pageQuery(start.headers.get("location"), "/app/login"));
    const decision = await postJson("/api/v1/oauth/consent", { oauthQuery: pageQuery(login.body.next ?? null, "/app/connect"), accept: true, scopes: ["read"] }, login.cookie);
    const secondCode = callbackCode((await decision.json() as { next: string }).next);
    const wrongVerifier = await tokenRequest({ grant_type: "authorization_code", code: secondCode, redirect_uri: CALLBACK, client_id: second, code_verifier: pkce().verifier, resource: RESOURCE });
    expect(wrongVerifier.status).toBe(401);
    expect(await wrongVerifier.json()).toMatchObject({ error: "invalid_request", error_description: "code verification failed" });
    const late = await tokenRequest({ grant_type: "authorization_code", code: secondCode, redirect_uri: CALLBACK, client_id: second, code_verifier: pair.verifier, resource: RESOURCE });
    expect(late.status).toBe(400);
    expect(await late.json()).toMatchObject({ error: "invalid_grant" });
  });

  test("a token without the MCP audience is refused at /mcp", async () => {
    const clientId = await registerClient();
    const { verifier, challenge } = pkce();
    const start = await authorize({ clientId, challenge });
    const login = await logIn("first", pageQuery(start.headers.get("location"), "/app/login"));
    const decision = await postJson("/api/v1/oauth/consent", { oauthQuery: pageQuery(login.body.next ?? null, "/app/connect"), accept: true, scopes: ["read"] }, login.cookie);
    const code = callbackCode((await decision.json() as { next: string }).next);
    const exchanged = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: clientId, code_verifier: verifier });
    expect(exchanged.status).toBe(200);
    const { access_token } = await exchanged.json() as Tokens;
    const response = await callTool(access_token, ...READ_TOOL);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });
});

describe("refresh and revocation", () => {
  test("refresh rotates, and reuse of a rotated token ends the family", async () => {
    const { clientId, tokens } = await connect("first", ["read", "offline_access"]);
    const rotated = await refresh(clientId, tokens.refresh_token);
    expect(rotated.status).toBe(200);
    const child = await rotated.json() as Tokens;
    expect(child.refresh_token).not.toBe(tokens.refresh_token);
    expect((await toolResult(await callTool(child.access_token, ...READ_TOOL))).isError).toBe(false);

    const reuse = await refresh(clientId, tokens.refresh_token);
    expect(reuse.status).toBe(400);
    expect(await reuse.json()).toMatchObject({ error: "invalid_grant" });
    expect((await refresh(clientId, child.refresh_token)).status).toBe(400);
    expect((await callTool(child.access_token, ...READ_TOOL)).status).toBe(401);
  });

  test("an expired access token is refused and a refresh restores access", async () => {
    const { clientId, tokens } = await connect("second", ["read", "offline_access"]);
    fixture.db.update(authOAuthAccessTokens).set({ expiresAt: new Date(Date.now() - 1000) }).run();
    const expired = await callTool(tokens.access_token, ...READ_TOOL);
    expect(expired.status).toBe(401);
    expect(expired.headers.get("www-authenticate")).toBe(`Bearer realm="worthnook-mcp", resource_metadata="${TEST_ORIGIN}/.well-known/oauth-protected-resource/mcp", error="invalid_token"`);
    const refreshed = await refresh(clientId, tokens.refresh_token);
    expect(refreshed.status).toBe(200);
    expect((await toolResult(await callTool((await refreshed.json() as Tokens).access_token, ...READ_TOOL))).isError).toBe(false);
  });

  test("logout ends that session's access tokens; a stay-connected client refreshes and continues", async () => {
    const offline = await connect("second", ["read", "offline_access"]);
    expect((await postJson("/api/v1/auth/logout", {}, offline.cookie)).status).toBe(200);
    expect((await callTool(offline.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    const refreshed = await refresh(offline.clientId, offline.tokens.refresh_token);
    expect(refreshed.status).toBe(200);
    expect((await toolResult(await callTool((await refreshed.json() as Tokens).access_token, ...READ_TOOL))).isError).toBe(false);

    const everywhere = await connect("second", ["read", "offline_access"]);
    expect((await postJson("/api/v1/auth/logout-everywhere", {}, everywhere.cookie)).status).toBe(200);
    expect((await toolResult(await callTool(everywhere.tokens.access_token, ...READ_TOOL))).isError).toBe(false);
    expect((await refresh(everywhere.clientId, everywhere.tokens.refresh_token)).status).toBe(200);
  });

  test("a session that expired without a logout does not end a stay-connected client, and its old access stays refused", async () => {
    const connection = await connect("second", ["read", "offline_access"]);
    fixture.db.update(authSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authSessions.userId, "second")).run();
    expect((await callTool(connection.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    const refreshed = await refresh(connection.clientId, connection.tokens.refresh_token);
    expect(refreshed.status).toBe(200);
    const renewed = await refreshed.json() as Tokens;
    expect((await toolResult(await callTool(renewed.access_token, ...READ_TOOL))).isError).toBe(false);
    expect((await callTool(connection.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    expect((await toolResult(await callTool((await (await refresh(connection.clientId, renewed.refresh_token)).json() as Tokens).access_token, ...READ_TOOL))).isError).toBe(false);
  });

  test("access from an expired session without Stay connected stays refused after a failed token request and the session's deletion", async () => {
    const connection = await connect("second", ["read"]);
    expect(connection.tokens.refresh_token).toBeUndefined();
    fixture.db.update(authSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authSessions.userId, "second")).run();
    expect((await callTool(connection.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    const invalid = await refresh(connection.clientId, "wnrt_not-a-real-token");
    expect(invalid.status).toBe(400);
    expect((await callTool(connection.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    const sessions = () => fixture.db.select().from(authSessions).where(eq(authSessions.userId, "second")).all().length;
    const before = sessions();
    const sessionRead = await fetch(`${fixture.base}/api/v1/users/me`, { headers: browser(connection.cookie) });
    expect(sessionRead.status).toBe(401);
    expect(sessions()).toBe(before - 1);
    expect((await callTool(connection.tokens.access_token, ...READ_TOOL)).status).toBe(401);
  });

  test("Log out everywhere does not revive access that an expired session already ended", async () => {
    const connection = await connect("second", ["read"]);
    fixture.db.update(authSessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(authSessions.userId, "second")).run();
    expect((await callTool(connection.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    const { cookie } = await logIn("second");
    expect((await postJson("/api/v1/auth/logout-everywhere", {}, cookie)).status).toBe(200);
    expect((await callTool(connection.tokens.access_token, ...READ_TOOL)).status).toBe(401);
  });

  test("the revocation endpoint ends an access token at the next request", async () => {
    const { clientId, tokens } = await connect("first", ["read", "offline_access"]);
    const revoked = await fetch(`${fixture.base}/oauth2/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": freshAddress() },
      body: new URLSearchParams({ token: tokens.access_token, token_type_hint: "access_token", client_id: clientId }),
    });
    expect(revoked.status).toBe(200);
    expect((await callTool(tokens.access_token, ...READ_TOOL)).status).toBe(401);
  });

  test("Disconnect ends one client's tokens; other connections and API keys keep working", async () => {
    const kept = await connect("first", ["read", "offline_access"]);
    const ended = await connect("first", ["read", "write", "offline_access"]);
    const key = await createKey(fixture.web, "first", { name: "survives", scopes: ["read"] });
    const listed = await fetch(`${fixture.base}/api/v1/oauth/connections`, { headers: browser(ended.cookie) });
    expect(listed.status).toBe(200);
    const { connections } = await listed.json() as { connections: Array<{ clientId: string; scopes: string[]; mayRefresh: boolean; client: unknown }> };
    expect(connections.find((c) => c.clientId === ended.clientId)).toMatchObject({ scopes: ["read", "write"], mayRefresh: true, client: { kind: "self_described", name: "Fixture assistant" } });

    for (let i = 0; i < 2; i++) expect((await disconnect(ended)).status).toBe(200);
    expect((await callTool(ended.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    expect((await refresh(ended.clientId, ended.tokens.refresh_token)).status).toBe(400);
    expect((await toolResult(await callTool(kept.tokens.access_token, ...READ_TOOL))).isError).toBe(false);
    expect((await toolResult(await callTool(key.secret, ...READ_TOOL))).isError).toBe(false);
    const after = await (await fetch(`${fixture.base}/api/v1/oauth/connections`, { headers: browser(ended.cookie) })).json() as { connections: Array<{ clientId: string }> };
    expect(after.connections.map((c) => c.clientId)).not.toContain(ended.clientId);
  });

  test("a password reset or change ends every connection and keeps API keys", async () => {
    const reset = await connect("second", ["read", "offline_access"]);
    const key = await createKey(fixture.web, "second", { name: "survives reset", scopes: ["read"] });
    passwords.second = randomUUID();
    await setUserPassword(fixture.web, fixture.db, "second", passwords.second);
    expect((await callTool(reset.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    expect((await refresh(reset.clientId, reset.tokens.refresh_token)).status).toBe(400);
    expect((await toolResult(await callTool(key.secret, ...READ_TOOL))).isError).toBe(false);

    const changed = await connect("second", ["read"]);
    const newPassword = randomUUID();
    const change = await fetch(`${fixture.base}/api/v1/users/me/password`, { method: "PUT", headers: browser(changed.cookie), body: JSON.stringify({ currentPassword: passwords.second, newPassword }) });
    expect(change.status).toBe(200);
    passwords.second = newPassword;
    expect((await callTool(changed.tokens.access_token, ...READ_TOOL)).status).toBe(401);
    expect(fixture.db.select().from(authOAuthRefreshTokens).where(eq(authOAuthRefreshTokens.userId, "second")).all()).toEqual([]);
  });
});

describe("Disconnect and reconnect", () => {
  test("a code held across a Disconnect and a read-only reconnect is refused, and the reconnect gets only what it approved", async () => {
    const held = await approve("first", ["read", "write", "offline_access"]);
    expect((await disconnect(held)).status).toBe(200);
    const again = await connect("first", ["read"], held);
    expect(again.tokens.refresh_token).toBeUndefined();
    const redeemed = await exchange(held);
    expect(redeemed.status).toBe(400);
    expect(await redeemed.json()).toMatchObject({ error: "invalid_grant" });
    expect((await toolResult(await callTool(again.tokens.access_token, ...READ_TOOL))).isError).toBe(false);
    expect(rowsFor("first", held.clientId)).toEqual({ access: 1, refresh: 0 });
  });

  test("a code held while the connection is gone is refused", async () => {
    const held = await approve("first", ["read", "offline_access"]);
    expect((await disconnect(held)).status).toBe(200);
    const redeemed = await exchange(held);
    expect(redeemed.status).toBe(400);
    expect(await redeemed.json()).toMatchObject({ error: "invalid_grant" });
    expect(rowsFor("first", held.clientId)).toEqual({ access: 0, refresh: 0 });
  });

  test("a password reset cancels a held code", async () => {
    const held = await approve("second", ["read", "offline_access"]);
    passwords.second = randomUUID();
    await setUserPassword(fixture.web, fixture.db, "second", passwords.second);
    expect((await exchange(held)).status).toBe(400);
    expect(fixture.db.select().from(authVerifications).all().filter((row) => row.value.includes('"userId":"second"'))).toEqual([]);
  });

  test("a refresh while the consent is gone mints nothing that survives", async () => {
    const { clientId, tokens } = await connect("first", ["read", "offline_access"]);
    fixture.db.delete(authOAuthConsents).where(eq(authOAuthConsents.clientId, clientId)).run();
    const refreshed = await refresh(clientId, tokens.refresh_token);
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toMatchObject({ error: "invalid_grant" });
    expect(fixture.db.select().from(authOAuthAccessTokens).where(eq(authOAuthAccessTokens.clientId, clientId)).all().filter((row) => row.revoked === null)).toHaveLength(1);
    expect(fixture.db.select().from(authOAuthRefreshTokens).where(eq(authOAuthRefreshTokens.clientId, clientId)).all().filter((row) => row.revoked === null)).toEqual([]);
  });

  test("a first approval held across a Disconnect and a narrower reconnect issues a code that is refused", async () => {
    const clientId = await registerClient();
    const { verifier, challenge } = pkce();
    const start = await authorize({ clientId, challenge, resource: RESOURCE });
    const login = await logIn("first", pageQuery(start.headers.get("location"), "/app/login"));
    const hold = await holdNextCreate("verification");
    try {
      const pending = postJson("/api/v1/oauth/consent", { oauthQuery: pageQuery(login.body.next ?? null, "/app/connect"), accept: true, scopes: ["read", "write", "offline_access"] }, login.cookie);
      await hold.arrived;
      expect((await disconnect({ clientId, cookie: login.cookie })).status).toBe(200);
      const again = await connect("first", ["read"], { clientId, cookie: login.cookie });
      hold.release();
      const decision = await pending;
      expect(decision.status).toBe(200);
      const redeemed = await exchange({ clientId, verifier, code: callbackCode((await decision.json() as { next: string }).next) });
      expect(redeemed.status).toBe(400);
      expect(rowsFor("first", clientId)).toEqual({ access: 1, refresh: 0 });
      expect((await toolResult(await callTool(again.tokens.access_token, ...READ_TOOL))).isError).toBe(false);
    } finally {
      hold.restore();
    }
  });

  test("a refresh in flight across a Disconnect and a reconnect with the same scopes is refused", async () => {
    const original = await connect("first", ["read", "write", "offline_access"]);
    const hold = await holdNextCreate("oauthRefreshToken");
    try {
      const pending = refresh(original.clientId, original.tokens.refresh_token);
      await hold.arrived;
      expect((await disconnect(original)).status).toBe(200);
      const again = await connect("first", ["read", "write", "offline_access"], original);
      hold.release();
      const response = await pending;
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_grant" });
      expect(rowsFor("first", original.clientId)).toEqual({ access: 1, refresh: 1 });
      expect((await toolResult(await callTool(again.tokens.access_token, ...READ_TOOL))).isError).toBe(false);
      expect((await refresh(original.clientId, again.tokens.refresh_token)).status).toBe(200);
    } finally {
      hold.restore();
    }
  });

  for (const reconnect of [false, true]) {
    const across = reconnect ? "a Disconnect and a read-only reconnect" : "a Disconnect";

    test(`a refresh in flight across ${across} is refused and leaves nothing behind`, async () => {
      const original = await connect("first", ["read", "write", "offline_access"]);
      const hold = await holdNextCreate("oauthRefreshToken");
      try {
        const pending = refresh(original.clientId, original.tokens.refresh_token);
        await hold.arrived;
        expect((await disconnect(original)).status).toBe(200);
        const again = reconnect ? await connect("first", ["read"], original) : undefined;
        hold.release();
        const response = await pending;
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: "invalid_grant" });
        expect(rowsFor("first", original.clientId)).toEqual({ access: again ? 1 : 0, refresh: 0 });
        if (again) {
          expect(again.tokens.refresh_token).toBeUndefined();
          expect((await toolResult(await callTool(again.tokens.access_token, ...READ_TOOL))).isError).toBe(false);
        }
        expect((await refresh(original.clientId, original.tokens.refresh_token)).status).toBe(400);
      } finally {
        hold.restore();
      }
    });

    test(`a code exchange in flight across ${across} is refused and leaves nothing behind`, async () => {
      const held = await approve("first", ["read", "write", "offline_access"]);
      const hold = await holdNextCreate("oauthRefreshToken");
      try {
        const pending = exchange(held);
        await hold.arrived;
        expect((await disconnect(held)).status).toBe(200);
        const again = reconnect ? await connect("first", ["read"], held) : undefined;
        hold.release();
        const response = await pending;
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: "invalid_grant" });
        expect(rowsFor("first", held.clientId)).toEqual({ access: again ? 1 : 0, refresh: 0 });
      } finally {
        hold.restore();
      }
    });

    test(`a code issued while a Disconnect${reconnect ? " and a reconnect with the same scopes" : ""} happens is refused at the token endpoint`, async () => {
      const original = await connect("first", ["read", "offline_access"]);
      const { verifier, challenge } = pkce();
      const hold = await holdNextCreate("verification");
      try {
        const pending = authorize({ clientId: original.clientId, challenge, scope: "read offline_access", resource: RESOURCE, cookie: original.cookie });
        await hold.arrived;
        expect((await disconnect(original)).status).toBe(200);
        const again = reconnect ? await connect("first", ["read", "offline_access"], original) : undefined;
        hold.release();
        const response = await pending;
        expect(response.status).toBe(302);
        const redeemed = await exchange({ clientId: original.clientId, verifier, code: callbackCode(response.headers.get("location") ?? "") });
        expect(redeemed.status).toBe(400);
        expect(rowsFor("first", original.clientId)).toEqual(again ? { access: 1, refresh: 1 } : { access: 0, refresh: 0 });
      } finally {
        hold.restore();
      }
    });
  }
});

describe("token request parameters", () => {
  test("a repeated code, refresh_token or grant_type is refused before the provider sees it", async () => {
    const other = await connect("first", ["read", "offline_access"]);
    const target = await connect("first", ["read", "write", "offline_access"]);
    const held = await approve("first", ["read", "offline_access"]);
    const before = { other: rowsFor("first", other.clientId), target: rowsFor("first", target.clientId), held: rowsFor("first", held.clientId) };
    const refused = [
      [["grant_type", "refresh_token"], ["refresh_token", other.tokens.refresh_token ?? ""], ["refresh_token", target.tokens.refresh_token ?? ""], ["client_id", target.clientId], ["resource", RESOURCE]],
      [["grant_type", "authorization_code"], ["code", held.code], ["code", held.code], ["redirect_uri", CALLBACK], ["client_id", held.clientId], ["code_verifier", held.verifier], ["resource", RESOURCE]],
      [["grant_type", "refresh_token"], ["grant_type", "authorization_code"], ["refresh_token", target.tokens.refresh_token ?? ""], ["client_id", target.clientId]],
    ] satisfies Array<Array<[string, string]>>;
    for (const form of refused) {
      const response = await tokenRequest(form);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_request" });
    }
    expect({ other: rowsFor("first", other.clientId), target: rowsFor("first", target.clientId), held: rowsFor("first", held.clientId) }).toEqual(before);
    expect((await exchange(held)).status).toBe(200);
    expect((await refresh(target.clientId, target.tokens.refresh_token)).status).toBe(200);
    expect((await refresh(other.clientId, other.tokens.refresh_token)).status).toBe(200);
  });

  test("a repeated resource is allowed", async () => {
    const approval = await approve("first", ["read"]);
    const exchanged = await tokenRequest([
      ["grant_type", "authorization_code"], ["code", approval.code], ["redirect_uri", CALLBACK], ["client_id", approval.clientId],
      ["code_verifier", approval.verifier], ["resource", RESOURCE], ["resource", RESOURCE],
    ]);
    expect(exchanged.status).toBe(200);
    expect(await exchanged.json()).toMatchObject({ scope: "read", token_type: "Bearer" });
  });

  test("a repeated client_id at authorize issues no code", async () => {
    const connected = await connect("first", ["read", "offline_access"]);
    const other = await registerClient();
    const codes = codeRows();
    for (const second of [connected.clientId, other]) {
      const query = new URLSearchParams({ response_type: "code", client_id: connected.clientId, redirect_uri: CALLBACK, scope: "read offline_access", state: "fixture-state", code_challenge: pkce().challenge, code_challenge_method: "S256", resource: RESOURCE });
      query.append("client_id", second);
      const response = await fetch(`${fixture.base}/oauth2/authorize?${query}`, { redirect: "manual", headers: { cookie: connected.cookie, "x-forwarded-for": freshAddress() } });
      expect(new URL(response.headers.get("location") ?? "", TEST_ORIGIN).searchParams.has("code")).toBe(false);
    }
    expect(codeRows()).toBe(codes);
  });
});

describe("narrowed approval", () => {
  test("re-approving without Stay connected ends renewal of the old grant and of a code issued before", async () => {
    const initial = await connect("first", ["read", "write", "offline_access"]);
    const held = await reapprove(initial, ["read", "write", "offline_access"]);
    const narrowed = await exchange(await reapprove(initial, ["read"]));
    expect(narrowed.status).toBe(200);
    const narrowedTokens = await narrowed.json() as Tokens;
    expect(narrowedTokens.refresh_token).toBeUndefined();
    const listed = await (await fetch(`${fixture.base}/api/v1/oauth/connections`, { headers: browser(initial.cookie) })).json() as { connections: Array<{ clientId: string; scopes: string[]; mayRefresh: boolean }> };
    expect(listed.connections.find((c) => c.clientId === initial.clientId)).toMatchObject({ scopes: ["read"], mayRefresh: false });

    const refreshed = await refresh(initial.clientId, initial.tokens.refresh_token);
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toMatchObject({ error: "invalid_grant" });
    const redeemed = await exchange(held);
    expect(redeemed.status).toBe(400);
    expect(await redeemed.json()).toMatchObject({ error: "invalid_grant" });
    expect(fixture.db.select().from(authOAuthRefreshTokens).where(eq(authOAuthRefreshTokens.clientId, initial.clientId)).all().filter((row) => row.revoked === null)).toEqual([]);
    expect((await toolResult(await callTool(narrowedTokens.access_token, ...READ_TOOL))).isError).toBe(false);
  });

  test("a narrowed scope=read refresh is refused when the consent no longer allows renewal", async () => {
    const initial = await connect("first", ["read", "write", "offline_access"]);
    await reapprove(initial, ["read"]);
    const refreshed = await refresh(initial.clientId, initial.tokens.refresh_token, "read");
    expect(refreshed.status).toBe(400);
    expect(await refreshed.json()).toMatchObject({ error: "invalid_grant" });
    expect(fixture.db.select().from(authOAuthRefreshTokens).where(eq(authOAuthRefreshTokens.clientId, initial.clientId)).all().filter((row) => row.revoked === null)).toEqual([]);
  });

  test("a client that keeps Stay connected but loses write renews only by asking for the narrower scope", async () => {
    const unchanged = await connect("first", ["read", "write", "offline_access"]);
    const renewed = await refresh(unchanged.clientId, unchanged.tokens.refresh_token);
    expect(renewed.status).toBe(200);
    expect(await renewed.json()).toMatchObject({ scope: "read write offline_access" });

    const wide = await connect("first", ["read", "write", "offline_access"]);
    await reapprove(wide, ["read", "offline_access"]);
    const refused = await refresh(wide.clientId, wide.tokens.refresh_token);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant" });

    const narrow = await connect("first", ["read", "write", "offline_access"]);
    await reapprove(narrow, ["read", "offline_access"]);
    const narrowed = await refresh(narrow.clientId, narrow.tokens.refresh_token, "read offline_access");
    expect(narrowed.status).toBe(200);
    const tokens = await narrowed.json() as Tokens;
    expect(tokens.scope).toBe("read offline_access");
    expect((await toolResult(await callTool(tokens.access_token, ...READ_TOOL))).isError).toBe(false);
    const again = await refresh(narrow.clientId, tokens.refresh_token);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ scope: "read offline_access" });
  });
});

describe("credentials", () => {
  test("inner REST calls check the original token on every call", async () => {
    const { clientId, cookie, tokens } = await connect("second", ["read", "write"]);
    const inner = (path: string, headers: Record<string, string> = {}) =>
      fixture.app.fetch(new Request(`${TEST_ORIGIN}/api/v1${path}`, { headers }), { [INTERNAL_OAUTH_ACCESS]: { token: tokens.access_token } });
    const me = await inner("/users/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ user: { id: "second" } });
    expect((await inner("/users/me", { "x-api-key": tokens.access_token })).status).toBe(400);
    expect((await inner("/oauth/connections")).status).toBe(403);
    await disconnect({ clientId, cookie });
    expect((await inner("/users/me")).status).toBe(401);
  });

  test("a connection gets the same catalog as an API key, and a dictated write has origin mcp", async () => {
    const { tokens } = await connect("first", ["read", "write"]);
    const key = await createKey(fixture.web, "first", { name: "catalog", scopes: ["read", "write"] });
    const list = async (credential: string) => {
      const response = await fetch(`${fixture.base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${credential}`, "content-type": "application/json", accept: "application/json", "mcp-protocol-version": MODERN_PROTOCOL_VERSION, "mcp-method": "tools/list" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: metadata } }),
      });
      return (await response.json() as { result: { tools: Array<{ name: string }> } }).result.tools.map((tool) => tool.name);
    };
    expect(await list(tokens.access_token)).toEqual(await list(key.secret));
    const recorded = await toolResult(await callTool(tokens.access_token, "record_transaction", { id: "oauth-dictated", accountId: "oauth-bank", amountCents: -500, date: "2026-10-01", force: true }));
    expect(recorded.isError).toBe(false);
    expect(fixture.db.select({ origin: transactions.origin }).from(transactions).where(eq(transactions.id, "oauth-dictated")).get())
      .toEqual({ origin: "mcp" });
  });

  test("two people's connections act as their own users", async () => {
    const first = await connect("first", ["read"]);
    const second = await connect("second", ["read"]);
    for (const [token, id] of [[first.tokens.access_token, "first"], [second.tokens.access_token, "second"]] as const) {
      const response = await fixture.app.fetch(new Request(`${TEST_ORIGIN}/api/v1/users/me`), { [INTERNAL_OAUTH_ACCESS]: { token } });
      expect(await response.json()).toMatchObject({ user: { id } });
    }
  });

  test("session-only OAuth routes refuse API keys and OAuth tokens", async () => {
    const { tokens } = await connect("first", ["read", "write"]);
    const key = await createKey(fixture.web, "first", { name: "no sessions", scopes: ["read", "write"] });
    for (const [method, path] of [["GET", "/api/v1/oauth/connections"], ["DELETE", "/api/v1/oauth/connections/client"], ["POST", "/api/v1/oauth/consent"], ["POST", "/api/v1/oauth/continue"]] as const) {
      const body = method === "POST" ? "{}" : undefined;
      const withKey = await fetch(`${fixture.base}${path}`, { method, headers: { "x-api-key": key.secret, "content-type": "application/json" }, body });
      expect(withKey.status, path).toBe(403);
      const withToken = await fetch(`${fixture.base}${path}`, { method, headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json" }, body });
      expect(withToken.status, path).toBe(401);
    }
  });
});

describe("browser continuation", () => {
  test("an existing session resumes to consent, then straight to the callback once approved", async () => {
    const { cookie } = await logIn("first");
    const clientId = await registerClient();
    const { challenge } = pkce();
    const start = await authorize({ clientId, challenge, resource: RESOURCE });
    const loginQuery = pageQuery(start.headers.get("location"), "/app/login");
    const resumed = await postJson("/api/v1/oauth/continue", { oauthQuery: loginQuery }, cookie);
    expect(resumed.status).toBe(200);
    const consentQuery = pageQuery((await resumed.json() as { next: string }).next, "/app/connect");
    const described = await postJson("/api/v1/oauth/consent/describe", { oauthQuery: consentQuery }, cookie);
    expect(await described.json()).toEqual({ client: { kind: "self_described", name: "Fixture assistant" }, callbackHost: "127.0.0.1:9", requested: ["read", "write", "offline_access"] });
    const decision = await postJson("/api/v1/oauth/consent", { oauthQuery: consentQuery, accept: true, scopes: ["read", "write"] }, cookie);
    callbackCode((await decision.json() as { next: string }).next);

    const again = await authorize({ clientId, challenge, scope: "read write", resource: RESOURCE });
    const direct = await postJson("/api/v1/oauth/continue", { oauthQuery: pageQuery(again.headers.get("location"), "/app/login") }, cookie);
    callbackCode((await direct.json() as { next: string }).next);
    const forced = await authorize({ clientId, challenge, scope: "read write", resource: RESOURCE, prompt: "login" });
    const relogin = await postJson("/api/v1/oauth/continue", { oauthQuery: pageQuery(forced.headers.get("location"), "/app/login") }, cookie);
    pageQuery((await relogin.json() as { next: string }).next, "/app/login");
  });

  test("cancel returns access_denied to the client", async () => {
    const clientId = await registerClient();
    const start = await authorize({ clientId, challenge: pkce().challenge, resource: RESOURCE });
    const login = await logIn("first", pageQuery(start.headers.get("location"), "/app/login"));
    const cancel = await postJson("/api/v1/oauth/consent", { oauthQuery: pageQuery(login.body.next ?? null, "/app/connect"), accept: false }, login.cookie);
    const next = new URL((await cancel.json() as { next: string }).next);
    expect(`${next.origin}${next.pathname}`).toBe(CALLBACK);
    expect(next.searchParams.get("error")).toBe("access_denied");
    expect(next.searchParams.get("iss")).toBe(TEST_ORIGIN);
    expect(next.searchParams.has("code")).toBe(false);
  });

  test("a tampered, duplicated or expired signed query is refused", async () => {
    const { cookie } = await logIn("first");
    const clientId = await registerClient();
    const start = await authorize({ clientId, challenge: pkce().challenge, resource: RESOURCE });
    const query = pageQuery(start.headers.get("location"), "/app/login");
    const params = new URLSearchParams(query);
    const tampered = new URLSearchParams(params);
    tampered.set("redirect_uri", "https://attacker.example/cb");
    const scoped = new URLSearchParams(params);
    scoped.set("scope", "read write offline_access admin");
    const duplicated = `${query}&client_id=${encodeURIComponent(clientId)}`;
    const expired = new URLSearchParams(params);
    expired.set("exp", "1");
    for (const oauthQuery of [tampered.toString(), scoped.toString(), duplicated, expired.toString(), "sig=forged"]) {
      for (const path of ["/api/v1/oauth/continue", "/api/v1/oauth/consent/describe"]) {
        const response = await postJson(path, { oauthQuery }, cookie);
        expect(response.status, `${path} ${oauthQuery.slice(0, 40)}`).toBe(400);
        expect(await response.json()).toMatchObject({ code: "invalid_oauth_request" });
      }
      const login = await postJson("/api/v1/auth/login", { username: "first", password: passwords.first, oauthQuery }, undefined);
      expect(login.status).toBe(400);
      expect(login.headers.getSetCookie()).toEqual([]);
    }
  });

  test("a cross-site form decision is refused", async () => {
    const { cookie } = await logIn("first");
    const response = await fetch(`${fixture.base}/api/v1/oauth/consent`, {
      method: "POST",
      headers: { ...browser(cookie), "content-type": "text/plain", origin: "https://attacker.example" },
      body: JSON.stringify({ oauthQuery: "sig=x", accept: false }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "cross_site_request" });
  });
});

describe("client metadata documents", () => {
  test("the Node transport refuses hosts that are not public before connecting", async () => {
    for (const url of ["https://localhost/client.json", "https://127.0.0.1/client.json", "https://10.0.0.1/client.json", "https://169.254.169.254/latest"]) {
      await expect(fetchClientMetadataResource(url), url).rejects.toThrow(/public-routable/);
    }
    await expect(fetchClientMetadataResource("https://[::1]/client.json")).rejects.toThrow();
    await expect(fetchClientMetadataResource("http://client.example/client.json")).rejects.toThrow(/HTTPS/);
  });

  test("a client named by its metadata document connects to the MCP resource", async () => {
    const clientId = "https://assistant.example/oauth/client.json";
    const fetched: string[] = [];
    const server = await startTestServer({
      fetchClientMetadata: async (input) => {
        fetched.push(String(input instanceof Request ? input.url : input));
        return new Response(JSON.stringify({
          client_id: clientId,
          client_name: "Example assistant",
          redirect_uris: [CALLBACK],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        }), { headers: { "content-type": "application/json" } });
      },
    });
    try {
      await setUserPassword(server.web, server.db, "first", passwords.first);
      const { verifier, challenge } = pkce();
      const start = await authorize({ clientId, challenge, resource: RESOURCE, base: server.base });
      expect(start.status).toBe(302);
      expect(fetched).toEqual([clientId]);
      const login = await logIn("first", pageQuery(start.headers.get("location"), "/app/login"), server.base);
      const consentQuery = pageQuery(login.body.next ?? null, "/app/connect");
      const described = await postJson("/api/v1/oauth/consent/describe", { oauthQuery: consentQuery }, login.cookie, server.base);
      expect(await described.json()).toMatchObject({ client: { kind: "metadata_document", name: "Example assistant", host: "assistant.example" } });
      const decision = await postJson("/api/v1/oauth/consent", { oauthQuery: consentQuery, accept: true, scopes: ["read"] }, login.cookie, server.base);
      const code = callbackCode((await decision.json() as { next: string }).next);
      const exchanged = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, client_id: clientId, code_verifier: verifier, resource: RESOURCE }, server.base);
      expect(exchanged.status).toBe(200);
      const { access_token } = await exchanged.json() as Tokens;
      expect((await toolResult(await callTool(access_token, ...READ_TOOL, server.base))).isError).toBe(false);
    } finally {
      await server.close();
    }
  });
});
