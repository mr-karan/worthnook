import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { AppEnv } from "../app.ts";
import { verifyKey } from "../auth/keys.ts";
import { SCOPES, type Scope } from "../auth/scopes.ts";
import { OAUTH_ACCESS_TOKEN_PREFIX, oauthDeployment, verifyOAuthAccess, type OAuthDeployment } from "../auth/oauth.ts";
import { clientAddress } from "../middleware/rate_limit.ts";
import { INTERNAL_CALLER_ADDRESS, INTERNAL_OAUTH_ACCESS, type AppBindings } from "../request_env.ts";
import { makeRequest } from "./api.ts";
import { asRecord, makeHandler, modernMetadata, MODERN_PROTOCOL_VERSION, PROTOCOL_VERSION, rpcError, rpcId, rpcMessageSchema, type RpcMessage } from "./protocol.ts";

export const MCP_BODY_LIMIT = 2 * 1024 * 1024;
const versions = [MODERN_PROTOCOL_VERSION, PROTOCOL_VERSION];
const allowedHeaders = new Set(["authorization", "content-type", "accept", "mcp-protocol-version", "mcp-method", "mcp-name"]);
type AppFetch = (request: globalThis.Request, bindings: AppBindings) => Response | Promise<Response>;

function jsonAccepted(accept: string | undefined): boolean {
  if (!accept) return false;
  const ranges = accept.split(",").map((item) => {
    const [type, ...params] = item.trim().toLowerCase().split(";");
    const quality = params.find((param) => param.trim().startsWith("q="));
    return { type, quality: quality === undefined ? 1 : Number(quality.trim().slice(2)) };
  });
  const match = ranges.find(({ type }) => type === "application/json")
    ?? ranges.find(({ type }) => type === "application/*")
    ?? ranges.find(({ type }) => type === "*/*");
  return match !== undefined && match.quality > 0 && match.quality <= 1;
}

function decodedName(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.startsWith("=?base64?") && value.endsWith("?=")) {
    const encoded = value.slice(9, -2);
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return undefined;
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded) return undefined;
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { return undefined; }
  }
  return /^[\x20-\x7e\t]*$/.test(value) && value.trim() === value ? value : undefined;
}

function protocolFailure(message: RpcMessage, headers: Headers) {
  const version = headers.get("mcp-protocol-version");
  const metadata = modernMetadata(message);
  const modern = metadata !== undefined || version === MODERN_PROTOCOL_VERSION ||
    headers.has("mcp-method") || headers.has("mcp-name");
  const id = message.id ?? null;
  if (version !== null && !versions.includes(version)) {
    return { ...rpcError(-32022, "Unsupported protocol version", id), error: {
      code: -32022, message: "Unsupported protocol version", data: { supported: versions, requested: version },
    } };
  }
  if (modern) {
    if (version === null || version !== metadata?.["io.modelcontextprotocol/protocolVersion"] ||
      version !== MODERN_PROTOCOL_VERSION || headers.get("mcp-method") !== message.method) {
      return rpcError(-32020, "Required MCP headers are missing or do not match the body", id);
    }
    if (["tools/call", "prompts/get", "resources/read"].includes(message.method)) {
      const name = message.method === "resources/read" ? message.params?.uri : message.params?.name;
      if (typeof name !== "string" || decodedName(headers.get("mcp-name") ?? undefined) !== name) {
        return rpcError(-32020, "Mcp-Name is missing, malformed or does not match the body", id);
      }
    }
    if (!asRecord(metadata?.["io.modelcontextprotocol/clientCapabilities"])) {
      return rpcError(-32602, "Required MCP client capabilities are missing", id);
    }
  } else if (version === null && !["initialize", "notifications/initialized"].includes(message.method)) {
    return rpcError(-32020, "MCP-Protocol-Version is required", id);
  }
  return undefined;
}

function bearerChallenge(deployment: OAuthDeployment | undefined, error?: "invalid_token" | "insufficient_scope"): string {
  const parts = ['realm="worthnook-mcp"'];
  if (deployment) parts.push(`resource_metadata="${deployment.resourceMetadataUrl}"`);
  if (error) parts.push(`error="${error}"`);
  // RFC 6750 section 3.1: name every scope the MCP needs, so a client can step up in one round trip.
  if (error === "insufficient_scope") parts.push(`scope="${SCOPES.join(" ")}"`);
  return `Bearer ${parts.join(", ")}`;
}

type InnerCredential = { kind: "api_key"; secret: string; scopes: ReadonlySet<Scope> } | { kind: "oauth"; token: string; scopes: ReadonlySet<Scope> };

async function readBody(request: globalThis.Request): Promise<string | undefined> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) > MCP_BODY_LIMIT) return undefined;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MCP_BODY_LIMIT) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, length).toString("utf8");
}

export function mcpRouter(appFetch: AppFetch) {
  const router = new Hono<AppEnv>();
  router.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    c.header("vary", "Origin");
    const origin = c.req.header("origin");
    if (origin !== undefined) {
      let parsed: URL;
      try { parsed = new URL(origin); }
      catch { return c.json(rpcError(-32000, "Origin refused", null), 403); }
      if (parsed.origin !== origin || !c.get("config").webSession.trustedOrigins.includes(origin)) {
        return c.json(rpcError(-32000, "Origin refused", null), 403);
      }
      c.header("access-control-allow-origin", origin);
      c.header("access-control-expose-headers", "www-authenticate");
    }
    if (c.req.method === "OPTIONS") {
      const requested = (c.req.header("access-control-request-headers") ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
      if (c.req.header("access-control-request-method") !== "POST" || requested.some((name) => !allowedHeaders.has(name))) {
        return c.json(rpcError(-32000, "Preflight refused", null), 403);
      }
      c.header("access-control-allow-methods", "POST");
      c.header("access-control-allow-headers", [...allowedHeaders].join(", "));
      return c.body(null, 204);
    }
    await next();
  });
  router.all("/", async (c) => {
    const credential = c.req.header("authorization");
    const bearer = credential?.match(/^Bearer ([A-Za-z0-9._~+\/-]+=*)$/i)?.[1];
    const web = c.get("web");
    const config = c.get("config");
    const deployment = oauthDeployment(config.webSession);
    if (!bearer) {
      c.header("www-authenticate", bearerChallenge(deployment));
      return c.json(rpcError(-32000, "A live user-owned Bearer API key or OAuth access token is required", null), 401);
    }
    let inner: InnerCredential;
    if (bearer.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)) {
      const access = web && deployment ? await verifyOAuthAccess(web, c.get("db"), deployment, bearer) : { kind: "inactive" as const };
      if (access.kind === "no_ledger_scope") {
        c.header("www-authenticate", bearerChallenge(deployment, "insufficient_scope"));
        return c.json(rpcError(-32000, "This connection holds no read or write scope", null), 403);
      }
      if (access.kind === "inactive") {
        c.header("www-authenticate", bearerChallenge(deployment, "invalid_token"));
        return c.json(rpcError(-32000, "The access token is not active", null), 401);
      }
      inner = { kind: "oauth", token: bearer, scopes: access.scopes };
    } else {
      const key = web ? await verifyKey(web, bearer) : undefined;
      if (!key?.userId) {
        c.header("www-authenticate", bearerChallenge(deployment));
        return c.json(rpcError(-32000, "A live user-owned Bearer API key or OAuth access token is required", null), 401);
      }
      inner = { kind: "api_key", secret: bearer, scopes: key.scopes };
    }
    if (c.req.method !== "POST") {
      c.header("allow", "POST, OPTIONS");
      return c.json(rpcError(-32600, "Use POST for MCP messages", null), 405);
    }
    if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
      return c.json(rpcError(-32600, "Content-Type must be application/json", null), 415);
    }
    if (!jsonAccepted(c.req.header("accept"))) return c.json(rpcError(-32600, "Accept must permit application/json", null), 406);
    const text = await readBody(c.req.raw);
    if (text === undefined) return c.json(rpcError(-32600, "MCP request body is too large", null), 413);
    let incoming: unknown;
    try { incoming = JSON.parse(text); }
    catch { return c.json(rpcError(-32700, "Parse error", null), 400); }
    const parsed = rpcMessageSchema.safeParse(incoming);
    if (!parsed.success) return c.json(rpcError(-32600, "Invalid JSON-RPC request", rpcId(incoming)), 400);
    const failure = protocolFailure(parsed.data, c.req.raw.headers);
    if (failure) return c.json(failure, 400);
    const bindings: AppBindings = {
      [INTERNAL_CALLER_ADDRESS]: { address: clientAddress(c, config.trustProxy) },
      ...(inner.kind === "oauth" ? { [INTERNAL_OAUTH_ACCESS]: { token: inner.token } } : {}),
    };
    const request = makeRequest({ server: new URL(c.req.url).origin, ...(inner.kind === "api_key" ? { apiKey: inner.secret } : {}) },
      async (url, init) => appFetch(new globalThis.Request(url.toString(), init), bindings));
    const reply = await makeHandler(request, { scopes: inner.scopes })(parsed.data);
    if (reply === null) return c.body(null, 202);
    const error = asRecord(asRecord(reply)?.error);
    const status: ContentfulStatusCode = modernMetadata(parsed.data) === undefined ? 200 : error?.code === -32601 ? 404 : error ? 400 : 200;
    return c.json(reply, status);
  });
  router.onError((_error, c) => c.json(rpcError(-32603, "Internal MCP error", null), 500));
  return router;
}
