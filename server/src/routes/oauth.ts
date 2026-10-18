import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import {
  consentBeforeMint,
  consentIdsByUser,
  deleteCodeOutsideConsent,
  deleteIssuedTokens,
  describeConnectRequest,
  detachExpiredSessionRefreshTokens,
  endOAuthConnections,
  issuedTokens,
  issuedWithinConsent,
  listConnections,
  nextAddress,
  OAUTH_SCOPES,
  oauthDeployment,
  verifiedOAuthQuery,
  type OAuthDeployment,
} from "../auth/oauth.ts";
import { scopeField } from "../auth/scopes.ts";
import { authEndpointUrl, CLIENT_IP_HEADER, type AuthEndpoint, type WebAuth } from "../auth/sessions.ts";
import { DomainError } from "../errors.ts";
import { clientAddress } from "../middleware/rate_limit.ts";
import { readJson, registerContracts } from "./_fields.ts";

export function isOAuthProtocolPath(path: string): boolean {
  return path.startsWith("/oauth2/") || path.startsWith("/.well-known/");
}

interface OAuthServer {
  web: WebAuth;
  deployment: OAuthDeployment;
}

function oauthServer(c: Context<AppEnv>): OAuthServer | undefined {
  const web = c.get("web");
  const deployment = oauthDeployment(c.get("config").webSession);
  return web && deployment ? { web, deployment } : undefined;
}

function protocolError(c: Context<AppEnv>, status: 400 | 404, error: string, description: string) {
  c.header("cache-control", "no-store");
  return c.json({ error, error_description: description }, status);
}

async function forward(c: Context<AppEnv>, server: OAuthServer, endpoint: AuthEndpoint, options: {
  headers: readonly string[];
  contentType?: string;
  body?: string;
  search?: string;
}): Promise<Response> {
  const headers = new Headers(options.contentType ? { "content-type": options.contentType } : {});
  for (const name of options.headers) {
    const value = c.req.header(name);
    if (value !== undefined) headers.set(name, value);
  }
  const address = clientAddress(c, c.get("config").trustProxy);
  if (address) headers.set(CLIENT_IP_HEADER, address);
  return server.web.handler(new Request(`${authEndpointUrl(server.web, endpoint)}${options.search ?? ""}`, {
    method: c.req.method,
    headers,
    body: options.body,
  }));
}

const COOKIE_FREE_CLIENT_HEADERS = ["content-type", "accept", "authorization", "user-agent"] as const;

const ADVERTISED_METADATA = [
  "issuer",
  "authorization_endpoint",
  "token_endpoint",
  "registration_endpoint",
  "revocation_endpoint",
  "revocation_endpoint_auth_methods_supported",
  "scopes_supported",
  "response_types_supported",
  "response_modes_supported",
  "grant_types_supported",
  "token_endpoint_auth_methods_supported",
  "token_endpoint_auth_signing_alg_values_supported",
  "code_challenge_methods_supported",
  "authorization_response_iss_parameter_supported",
  "client_id_metadata_document_supported",
] as const;

function isLoopbackHttp(value: string): boolean {
  const url = URL.parse(value);
  return url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

const httpsOrLoopbackUrl = z.string().max(2048).refine((value) => {
  const url = URL.parse(value);
  if (!url || url.hash || value.includes("#") || url.username || url.password) return false;
  return url.protocol === "https:" || isLoopbackHttp(value);
}, "must be an https address, or http on localhost, 127.0.0.1 or [::1], with no fragment");

const registrationSchema = z.strictObject({
  redirect_uris: z.array(httpsOrLoopbackUrl).min(1).max(10),
  token_endpoint_auth_method: z.enum(["none", "client_secret_basic", "client_secret_post"]).optional(),
  grant_types: z.array(z.enum(["authorization_code", "refresh_token"])).min(1).optional(),
  response_types: z.array(z.literal("code")).min(1).optional(),
  client_name: z.string().trim().min(1).max(128).optional(),
  client_uri: httpsOrLoopbackUrl.optional(),
  logo_uri: httpsOrLoopbackUrl.optional(),
  tos_uri: httpsOrLoopbackUrl.optional(),
  policy_uri: httpsOrLoopbackUrl.optional(),
  contacts: z.array(z.string().max(256)).max(5).optional(),
  scope: z.string().max(256).refine((value) => value.split(" ").every((s) => (OAUTH_SCOPES as readonly string[]).includes(s)), "scope may name only read, write and offline_access").optional(),
  software_id: z.string().max(256).optional(),
  software_version: z.string().max(64).optional(),
  application_type: z.enum(["web", "native"]).optional(),
});

export const oauthProtocolRouter = new Hono<AppEnv>();

oauthProtocolRouter.use("/oauth2/*", bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ error: "invalid_request", error_description: "Request body too large." }, 413),
}));

function protectedResourceMetadata(c: Context<AppEnv>) {
  const server = oauthServer(c);
  if (!server) return protocolError(c, 404, "not_found", "OAuth is off on this server.");
  c.header("cache-control", "public, max-age=300");
  return c.json({
    resource: server.deployment.resource,
    authorization_servers: [server.deployment.origin],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Worthnook",
  });
}
oauthProtocolRouter.get("/.well-known/oauth-protected-resource/mcp", protectedResourceMetadata);
oauthProtocolRouter.get("/.well-known/oauth-protected-resource", protectedResourceMetadata);

oauthProtocolRouter.get("/.well-known/oauth-authorization-server", async (c) => {
  const server = oauthServer(c);
  if (!server) return protocolError(c, 404, "not_found", "OAuth is off on this server.");
  const metadata = new Map(Object.entries(await server.web.api.getOAuthServerConfig()));
  c.header("cache-control", "public, max-age=300");
  return c.json(Object.fromEntries(ADVERTISED_METADATA.filter((field) => metadata.has(field)).map((field) => [field, metadata.get(field)])));
});

oauthProtocolRouter.get("/oauth2/authorize", async (c) => {
  const server = oauthServer(c);
  if (!server) return protocolError(c, 404, "not_found", "OAuth is off on this server.");
  const db = c.get("db");
  const search = new URL(c.req.url).search;
  const consentBefore = consentIdsByUser(db, new URLSearchParams(search).get("client_id") ?? "");
  const response = await forward(c, server, "/oauth2/authorize", {
    headers: ["cookie", "accept", "user-agent", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"],
    search,
  });
  await deleteCodeOutsideConsent(server.web, db, response.headers.get("location") ?? "", consentBefore);
  response.headers.set("referrer-policy", "no-referrer");
  return response;
});

/** RFC 6749 section 3.2 forbids a repeated parameter; RFC 8707 allows a repeated resource. */
function hasRepeatedParameter(form: URLSearchParams): boolean {
  const seen = new Set<string>();
  for (const name of form.keys()) {
    if (name !== "resource" && seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

oauthProtocolRouter.post("/oauth2/token", async (c) => {
  const server = oauthServer(c);
  if (!server) return protocolError(c, 404, "not_found", "OAuth is off on this server.");
  const db = c.get("db");
  const body = await c.req.text();
  const form = new URLSearchParams(body);
  if (hasRepeatedParameter(form)) return protocolError(c, 400, "invalid_request", "Only resource may repeat in a token request.");
  const before = await consentBeforeMint(server.web, db, form);
  detachExpiredSessionRefreshTokens(db);
  const response = await forward(c, server, "/oauth2/token", { headers: COOKIE_FREE_CLIENT_HEADERS, body });
  if (!response.ok) return response;
  const tokens = issuedTokens.parse(await response.clone().json());
  if (before && issuedWithinConsent(db, before, tokens)) return response;
  await deleteIssuedTokens(server.web, db, tokens);
  return protocolError(c, 400, "invalid_grant", "The connection this grant came from has ended or no longer allows this.");
});

oauthProtocolRouter.post("/oauth2/revoke", async (c) => {
  const server = oauthServer(c);
  if (!server) return protocolError(c, 404, "not_found", "OAuth is off on this server.");
  return forward(c, server, "/oauth2/revoke", { headers: COOKIE_FREE_CLIENT_HEADERS, body: await c.req.text() });
});

oauthProtocolRouter.post("/oauth2/register", async (c) => {
  const server = oauthServer(c);
  if (!server) return protocolError(c, 404, "not_found", "OAuth is off on this server.");
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    return protocolError(c, 400, "invalid_client_metadata", "The body must be a JSON object.");
  }
  const registration = registrationSchema.safeParse(body);
  if (!registration.success) {
    const issue = registration.error.issues[0];
    const field = issue?.path.join(".") || "body";
    const error = field.startsWith("redirect_uris") ? "invalid_redirect_uri" : "invalid_client_metadata";
    return protocolError(c, 400, error, `${field}: ${issue?.message ?? "refused"}`);
  }
  // A client whose every callback is on loopback http is a native app
  // (RFC 8252). Desktop assistants often leave application_type out, and the
  // library would read that as a web client and refuse loopback callbacks.
  const { application_type, ...client } = registration.data;
  const native = registration.data.redirect_uris.every(isLoopbackHttp);
  return forward(c, server, "/oauth2/register", {
    headers: ["accept", "user-agent"],
    contentType: "application/json",
    body: JSON.stringify({ ...client, application_type: application_type ?? (native ? "native" : "web") }),
  });
});

oauthProtocolRouter.all("/oauth2/*", (c) => protocolError(c, 404, "not_found", `No OAuth endpoint at ${c.req.method} ${c.req.path}.`));
oauthProtocolRouter.all("/.well-known/*", (c) => protocolError(c, 404, "not_found", `Nothing is published at ${c.req.path}.`));

export const oauthSessionRouter = new Hono<AppEnv>();

const oauthQueryField = z.string().min(1).max(8192);
const continueSchema = z.strictObject({ oauthQuery: oauthQueryField });
const describeSchema = z.strictObject({ oauthQuery: oauthQueryField });
const decisionSchema = z.discriminatedUnion("accept", [
  z.strictObject({
    oauthQuery: oauthQueryField,
    accept: z.literal(true),
    scopes: z.array(z.enum(OAUTH_SCOPES)).min(1).refine((scopes) => new Set(scopes).size === scopes.length, "scopes must not repeat"),
  }),
  z.strictObject({ oauthQuery: oauthQueryField, accept: z.literal(false) }),
]);
const clientIdParam = z.string().min(1).max(2048);

const clientIdentity = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("metadata_document"), name: z.string(), host: z.string() }),
  z.strictObject({ kind: z.literal("self_described"), name: z.string() }),
]);
const nextResponse = z.strictObject({ next: z.string() });
const describeResponse = z.strictObject({
  client: clientIdentity,
  callbackHost: z.string(),
  requested: z.array(z.enum(OAUTH_SCOPES)),
});
const connectionsResponse = z.strictObject({
  connections: z.array(z.strictObject({
    clientId: z.string(),
    client: clientIdentity,
    scopes: z.array(scopeField),
    mayRefresh: z.boolean(),
    connectedAt: z.number().int(),
  })),
});
const okResponse = z.strictObject({ ok: z.literal(true) });
const libraryRedirect = z.object({ redirect: z.literal(true), url: z.string() });

function requireOAuth(c: Context<AppEnv>): OAuthServer & { userId: string } {
  const server = oauthServer(c);
  if (!server) throw new DomainError("OAuth connections are off on this server.", 503, "oauth_unavailable");
  const userId = c.get("userId");
  if (userId === null) throw new Error("a session route ran without a session user");
  return { ...server, userId };
}

const invalidRequest = () => new DomainError("This connection request is not valid or has expired. Start again from your assistant.", 400, "invalid_oauth_request");

async function decide(c: Context<AppEnv>, server: OAuthServer, endpoint: "/oauth2/consent" | "/oauth2/continue", signed: URLSearchParams, body: Record<string, unknown>) {
  const headers = new Headers({ "content-type": "application/json", accept: "application/json" });
  for (const name of ["cookie", "origin", "user-agent"]) {
    const value = c.req.header(name);
    if (value !== undefined) headers.set(name, value);
  }
  const address = clientAddress(c, c.get("config").trustProxy);
  if (address) headers.set(CLIENT_IP_HEADER, address);
  const db = c.get("db");
  const consentBefore = consentIdsByUser(db, signed.get("client_id") ?? "");
  const upstream = await server.web.handler(new Request(authEndpointUrl(server.web, endpoint), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }));
  if (upstream.status === 400) throw invalidRequest();
  if (!upstream.ok) throw new Error(`the OAuth provider answered HTTP ${upstream.status}`);
  const answer = libraryRedirect.parse(await upstream.json());
  await deleteCodeOutsideConsent(server.web, db, answer.url, consentBefore);
  c.header("cache-control", "no-store");
  return c.json({ next: nextAddress(server.deployment, signed, answer.url) } satisfies z.infer<typeof nextResponse>);
}

oauthSessionRouter.post("/continue", async (c) => {
  const { oauthQuery } = continueSchema.parse(await readJson(c));
  const server = requireOAuth(c);
  const signed = await verifiedOAuthQuery(server.web, oauthQuery);
  if (!signed) throw invalidRequest();
  return decide(c, server, "/oauth2/continue", signed, { postLogin: true, oauth_query: oauthQuery });
});

oauthSessionRouter.post("/consent/describe", async (c) => {
  const { oauthQuery } = describeSchema.parse(await readJson(c));
  const server = requireOAuth(c);
  const request = await describeConnectRequest(server.web, c.get("db"), oauthQuery);
  if (!request) throw invalidRequest();
  c.header("cache-control", "no-store");
  return c.json(request satisfies z.infer<typeof describeResponse>);
});

oauthSessionRouter.post("/consent", async (c) => {
  const decision = decisionSchema.parse(await readJson(c));
  const server = requireOAuth(c);
  const request = await describeConnectRequest(server.web, c.get("db"), decision.oauthQuery);
  const signed = await verifiedOAuthQuery(server.web, decision.oauthQuery);
  if (!request || !signed) throw invalidRequest();
  if (!decision.accept) return decide(c, server, "/oauth2/consent", signed, { accept: false, oauth_query: decision.oauthQuery });
  if (decision.scopes.some((scope) => !request.requested.includes(scope))) {
    throw new DomainError("Choose only permissions the client asked for.", 400, "scope_not_requested");
  }
  if (!decision.scopes.some((scope) => scope !== "offline_access")) {
    throw new DomainError("Choose read, write or both.", 400, "ledger_scope_required");
  }
  return decide(c, server, "/oauth2/consent", signed, { accept: true, scope: decision.scopes.join(" "), oauth_query: decision.oauthQuery });
});

oauthSessionRouter.get("/connections", (c) => {
  const { userId } = requireOAuth(c);
  c.header("cache-control", "no-store");
  return c.json({ connections: listConnections(c.get("db"), userId) } satisfies z.infer<typeof connectionsResponse>);
});

oauthSessionRouter.delete("/connections/:clientId", (c) => {
  const clientId = clientIdParam.parse(c.req.param("clientId"));
  const { userId } = requireOAuth(c);
  endOAuthConnections(c.get("db"), userId, clientId);
  return c.json({ ok: true } satisfies z.infer<typeof okResponse>);
});

const sessionErrors = {
  401: { description: "No browser session.", codes: ["unauthorized"] },
  403: { description: "An API key or a cross-site request.", codes: ["insufficient_scope", "cross_site_request"] },
  503: { description: "OAuth needs WORTHNOOK_PUBLIC_URL.", codes: ["oauth_unavailable"] },
} as const;

registerContracts("/api/v1/oauth", {
  "POST /continue": {
    summary: "Resume an assistant's connection request",
    description: "Session only. Verifies the signed request and returns the next address: the consent page, the login page when a fresh login is required, or the assistant's callback.",
    body: continueSchema,
    responses: { 200: nextResponse },
    errors: { ...sessionErrors, 400: { description: "The signed request is not valid.", codes: ["invalid_oauth_request", "validation_failed", "invalid_json"] } },
  },
  "POST /consent/describe": {
    summary: "Describe an assistant's connection request",
    description: "Session only. Verifies the signed request and names the client, where it returns, and the permissions it asks for.",
    body: describeSchema,
    responses: { 200: describeResponse },
    errors: { ...sessionErrors, 400: { description: "The signed request is not valid.", codes: ["invalid_oauth_request", "validation_failed", "invalid_json"] } },
  },
  "POST /consent": {
    summary: "Connect or cancel an assistant's request",
    description: "Session only. Connect grants only the chosen permissions, which must include read or write. Returns the assistant's callback address.",
    body: decisionSchema,
    responses: { 200: nextResponse },
    errors: { ...sessionErrors, 400: { description: "The request or the choice is not valid.", codes: ["invalid_oauth_request", "scope_not_requested", "ledger_scope_required", "validation_failed", "invalid_json"] } },
  },
  "GET /connections": {
    summary: "List your connected assistants",
    responses: { 200: connectionsResponse },
    errors: sessionErrors,
  },
  "DELETE /connections/:clientId": {
    summary: "Disconnect an assistant",
    description: "Session only. Ends that client's tokens, unexchanged codes and consent for you. The next request with any of them is refused. Repeating it is harmless.",
    responses: { 200: okResponse },
    errors: { ...sessionErrors, 400: { description: "The client id is not valid.", codes: ["validation_failed"] } },
  },
});
