import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import {
  getOAuthProviderApi,
  oauthProvider,
  verifyOAuthQueryParams,
  type ClientMetadataResourceFetch,
  type VerificationValue,
} from "@better-auth/oauth-provider";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, isAPIError } from "better-auth/api";
import { and, eq, inArray, lt } from "drizzle-orm";
import { z } from "zod";

import type { WebSessionPolicy } from "../config.ts";
import type { Db } from "../db/index.ts";
import {
  authOAuthAccessTokens,
  authOAuthClients,
  authOAuthConsents,
  authOAuthRefreshTokens,
  authSessions,
  authVerifications,
} from "../db/schema.ts";
import { SCOPES, type Scope } from "./scopes.ts";
import type { WebAuth } from "./sessions.ts";
import { findUser } from "./users.ts";

export const OAUTH_ACCESS_TOKEN_PREFIX = "wnat_";
const OAUTH_REFRESH_TOKEN_PREFIX = "wnrt_";

export const OAUTH_SCOPES = [...SCOPES, "offline_access"] as const;
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

export const OAUTH_LOGIN_PATH = "/app/login";
export const OAUTH_CONSENT_PATH = "/app/connect";

export interface OAuthDeployment {
  origin: string;
  resource: string;
  resourceMetadataUrl: string;
}

export function oauthDeployment(policy: WebSessionPolicy): OAuthDeployment | undefined {
  const origin = policy.trustedOrigins[0];
  if (origin === undefined) return undefined;
  return {
    origin,
    resource: `${origin}/mcp`,
    resourceMetadataUrl: `${origin}/.well-known/oauth-protected-resource/mcp`,
  };
}

export function oauthPlugins(
  deployment: OAuthDeployment | undefined,
  fetchClientMetadata: ClientMetadataResourceFetch = fetchClientMetadataResource,
) {
  const resources = deployment ? [deployment.resource] : [];
  const provider = oauthProvider({
    loginPage: OAUTH_LOGIN_PATH,
    consentPage: OAUTH_CONSENT_PATH,
    scopes: [...OAUTH_SCOPES],
    grantTypes: ["authorization_code", "refresh_token"],
    disableJwtPlugin: true,
    storeTokens: "hashed",
    prefix: { opaqueAccessToken: OAUTH_ACCESS_TOKEN_PREFIX, refreshToken: OAUTH_REFRESH_TOKEN_PREFIX },
    resources,
    clientRegistrationDefaultResources: resources,
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    clientRegistrationDefaultScopes: [...OAUTH_SCOPES],
    advertisedMetadata: { scopes_supported: [...OAUTH_SCOPES] },
  });
  return [
    provider,
    // The Node transport resolves the host once, refuses non-public addresses, and connects to the checked one.
    cimd({ fetchClientMetadataResource: fetchClientMetadata, metadataProfile: "mcp-2026-07-28" }),
    serverOnlyProviderPlugin(provider.options),
  ];
}

/** The provider's API needs a real endpoint context, so it runs inside server-only endpoints. */
function serverOnlyProviderPlugin(options: Parameters<typeof getOAuthProviderApi>[1]) {
  return {
    id: "worthnook-oauth-access",
    endpoints: {
      worthnookActiveAccessToken: createAuthEndpoint("/worthnook/active-access-token", {
        method: "POST",
        body: z.object({ token: z.string() }),
        metadata: { SERVER_ONLY: true },
      }, async (ctx) => {
        try {
          return { payload: await getOAuthProviderApi(ctx, options).requireActiveAccessToken(ctx.body.token) };
        } catch (error) {
          // The provider answers an unknown, expired or revoked token with an APIError.
          if (isAPIError(error)) return { payload: null };
          throw error;
        }
      }),
      worthnookStoredTokenHash: createAuthEndpoint("/worthnook/stored-token-hash", {
        method: "POST",
        body: z.object({ token: z.string(), type: z.enum(["access_token", "refresh_token", "authorization_code"]) }),
        metadata: { SERVER_ONLY: true },
      }, async (ctx) => ({ hash: await getOAuthProviderApi(ctx, options).hashToken(ctx.body.token, ctx.body.type) })),
    },
  } satisfies BetterAuthPlugin;
}

// The provider strips the prefix before it hashes a token.
async function storedTokenHash(web: WebAuth, token: string, type: "access_token" | "refresh_token" | "authorization_code"): Promise<string> {
  const prefix = type === "access_token" ? OAUTH_ACCESS_TOKEN_PREFIX : type === "refresh_token" ? OAUTH_REFRESH_TOKEN_PREFIX : "";
  const unprefixed = token.startsWith(prefix) ? token.slice(prefix.length) : token;
  return (await web.api.worthnookStoredTokenHash({ body: { token: unprefixed, type } })).hash;
}

const activeTokenPayload = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  sub: z.string(),
  client_id: z.string(),
  scope: z.string(),
  token_type: z.literal("Bearer"),
});

const storedScopes = z.array(z.string());

function approvedScopes(consent: { scopes: string }): ReadonlySet<string> {
  return new Set(storedScopes.parse(JSON.parse(consent.scopes)));
}

export type OAuthAccess =
  | { kind: "active"; userId: string; clientId: string; scopes: ReadonlySet<Scope> }
  | { kind: "no_ledger_scope" }
  | { kind: "inactive" };

export async function verifyOAuthAccess(web: WebAuth, db: Db, deployment: OAuthDeployment, token: string): Promise<OAuthAccess> {
  const { payload } = await web.api.worthnookActiveAccessToken({ body: { token } });
  const claims = activeTokenPayload.safeParse(payload);
  if (!claims.success) return { kind: "inactive" };
  const { iss, aud, sub, client_id: clientId, scope } = claims.data;
  const audience = typeof aud === "string" ? [aud] : aud;
  if (iss !== deployment.origin || audience.length !== 1 || audience[0] !== deployment.resource) return { kind: "inactive" };
  if (!findUser(db, sub)) return { kind: "inactive" };
  const consent = db.select({ scopes: authOAuthConsents.scopes })
    .from(authOAuthConsents)
    .where(and(eq(authOAuthConsents.clientId, clientId), eq(authOAuthConsents.userId, sub)))
    .get();
  if (!consent) return { kind: "inactive" };
  const approved = approvedScopes(consent);
  const granted = new Set(scope.split(" "));
  const scopes = new Set(SCOPES.filter((s) => granted.has(s) && approved.has(s)));
  if (scopes.size === 0) return { kind: "no_ledger_scope" };
  return { kind: "active", userId: sub, clientId, scopes };
}

interface GrantHolder {
  userId: string;
  clientId: string;
}

type StoredCode = Pick<VerificationValue, "type" | "userId"> & { query: Pick<VerificationValue["query"], "client_id" | "scope"> };

// The provider stores an authorization code as a verification row of JSON.
const storedCode = z.object({
  type: z.literal("authorization_code"),
  userId: z.string(),
  query: z.object({ client_id: z.string(), scope: z.string().optional() }),
}) satisfies z.ZodType<StoredCode>;

type IssuedCode = GrantHolder & { scopes: string[] };

function issuedCode(value: string): IssuedCode | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return undefined;
  }
  const code = storedCode.safeParse(parsed);
  if (!code.success) return undefined;
  return { userId: code.data.userId, clientId: code.data.query.client_id, scopes: code.data.query.scope?.split(" ") ?? [] };
}

function codeHolder(db: Db, identifier: string): IssuedCode | undefined {
  const row = db.select({ value: authVerifications.value }).from(authVerifications).where(eq(authVerifications.identifier, identifier)).get();
  return row && issuedCode(row.value);
}

function currentConsent(db: Db, grant: GrantHolder) {
  return db.select({ id: authOAuthConsents.id, scopes: authOAuthConsents.scopes })
    .from(authOAuthConsents)
    .where(and(eq(authOAuthConsents.clientId, grant.clientId), eq(authOAuthConsents.userId, grant.userId)))
    .get();
}

export function endOAuthConnections(db: Db, userId: string, clientId?: string): void {
  const owned = (table: typeof authOAuthAccessTokens | typeof authOAuthRefreshTokens | typeof authOAuthConsents) =>
    and(eq(table.userId, userId), clientId === undefined ? undefined : eq(table.clientId, clientId));
  db.transaction((tx) => {
    const codes = tx.select({ id: authVerifications.id, value: authVerifications.value }).from(authVerifications).all()
      .filter((row) => {
        const code = issuedCode(row.value);
        return code?.userId === userId && (clientId === undefined || code.clientId === clientId);
      })
      .map((row) => row.id);
    if (codes.length > 0) tx.delete(authVerifications).where(inArray(authVerifications.id, codes)).run();
    tx.delete(authOAuthAccessTokens).where(owned(authOAuthAccessTokens)).run();
    tx.delete(authOAuthRefreshTokens).where(owned(authOAuthRefreshTokens)).run();
    tx.delete(authOAuthConsents).where(owned(authOAuthConsents)).run();
  });
}

export type ConsentBeforeMint = GrantHolder & { consentId: string };

/** The provider's code and refresh grants never read the consent. */
export async function consentBeforeMint(web: WebAuth, db: Db, form: URLSearchParams): Promise<ConsentBeforeMint | undefined> {
  let holder: GrantHolder | undefined;
  const grantType = form.get("grant_type");
  if (grantType === "authorization_code") {
    holder = codeHolder(db, await storedTokenHash(web, form.get("code") ?? "", "authorization_code"));
  } else if (grantType === "refresh_token") {
    const hash = await storedTokenHash(web, form.get("refresh_token") ?? "", "refresh_token");
    holder = db.select({ userId: authOAuthRefreshTokens.userId, clientId: authOAuthRefreshTokens.clientId })
      .from(authOAuthRefreshTokens)
      .where(eq(authOAuthRefreshTokens.token, hash))
      .get();
  }
  const consentId = holder && currentConsent(db, holder)?.id;
  return holder && consentId ? { ...holder, consentId } : undefined;
}

export const issuedTokens = z.object({ access_token: z.string(), refresh_token: z.string().optional(), scope: z.string() });
export type IssuedTokens = z.infer<typeof issuedTokens>;

/** The refresh grant takes the rotated token's scopes or narrower ones without reading the consent, and issues another refresh token when the rotated one held offline_access. */
export function issuedWithinConsent(db: Db, before: ConsentBeforeMint, tokens: IssuedTokens): boolean {
  const consent = currentConsent(db, before);
  if (consent?.id !== before.consentId) return false;
  const approved = approvedScopes(consent);
  return tokens.scope.split(" ").every((s) => approved.has(s)) && (tokens.refresh_token === undefined || approved.has("offline_access"));
}

export async function deleteIssuedTokens(web: WebAuth, db: Db, tokens: IssuedTokens): Promise<void> {
  const access = await storedTokenHash(web, tokens.access_token, "access_token");
  const refresh = tokens.refresh_token === undefined ? undefined : await storedTokenHash(web, tokens.refresh_token, "refresh_token");
  db.transaction((tx) => {
    tx.delete(authOAuthAccessTokens).where(eq(authOAuthAccessTokens.token, access)).run();
    if (refresh !== undefined) tx.delete(authOAuthRefreshTokens).where(eq(authOAuthRefreshTokens.token, refresh)).run();
  });
}

export function consentIdsByUser(db: Db, clientId: string): ReadonlyMap<string, string> {
  const rows = db.select({ id: authOAuthConsents.id, userId: authOAuthConsents.userId })
    .from(authOAuthConsents)
    .where(eq(authOAuthConsents.clientId, clientId))
    .all();
  return new Map(rows.flatMap((row) => (row.userId === null ? [] : [[row.userId, row.id] as const])));
}

/** A first approval has no consent id to compare, so it accepts the consent that exists now, even one a reconnect wrote mid-request. */
function sameConsentOrFirstApprovalCovers(code: IssuedCode, consentNow: ReturnType<typeof currentConsent>, consentIdBefore: string | undefined): boolean {
  if (!consentNow) return false;
  const firstApproval = consentIdBefore === undefined;
  const approved = approvedScopes(consentNow);
  return (firstApproval || consentIdBefore === consentNow.id) && code.scopes.every((s) => approved.has(s));
}

/** The provider reads the consent and writes the code in separate steps. */
export async function deleteCodeOutsideConsent(web: WebAuth, db: Db, address: string, consentBefore: ReadonlyMap<string, string>): Promise<void> {
  const code = URL.parse(address)?.searchParams.get("code");
  if (!code) return;
  const identifier = await storedTokenHash(web, code, "authorization_code");
  const holder = codeHolder(db, identifier);
  if (!holder) return;
  if (sameConsentOrFirstApprovalCovers(holder, currentConsent(db, holder), consentBefore.get(holder.userId))) return;
  db.delete(authVerifications).where(eq(authVerifications.identifier, identifier)).run();
}

/** The refresh grant copies a refresh token's browser session onto the tokens it mints, and the provider refuses an access token whose session expired. */
export function detachExpiredSessionRefreshTokens(db: Db): void {
  const expired = db.select({ id: authSessions.id }).from(authSessions).where(lt(authSessions.expiresAt, new Date()));
  db.update(authOAuthRefreshTokens).set({ sessionId: null }).where(inArray(authOAuthRefreshTokens.sessionId, expired)).run();
}

/** Deleting a session nulls its access tokens' session, and the provider checks a token's session only while one is set. */
export function deleteExpiredSessionAccessTokens(db: Db, userId: string): void {
  const expired = db.select({ id: authSessions.id }).from(authSessions).where(and(eq(authSessions.userId, userId), lt(authSessions.expiresAt, new Date())));
  db.delete(authOAuthAccessTokens).where(inArray(authOAuthAccessTokens.sessionId, expired)).run();
}

export type ClientIdentity =
  | { kind: "metadata_document"; name: string; host: string }
  | { kind: "self_described"; name: string };

export interface Connection {
  clientId: string;
  client: ClientIdentity;
  scopes: Scope[];
  mayRefresh: boolean;
  connectedAt: number;
}

function clientIdentity(row: { clientId: string; name: string | null; clientDiscoveryId: string | null }): ClientIdentity {
  const name = row.name?.trim() || "Unnamed client";
  if (row.clientDiscoveryId !== null) return { kind: "metadata_document", name, host: new URL(row.clientId).host };
  return { kind: "self_described", name };
}

export function listConnections(db: Db, userId: string): Connection[] {
  return db.select({
    clientId: authOAuthConsents.clientId,
    scopes: authOAuthConsents.scopes,
    createdAt: authOAuthConsents.createdAt,
    name: authOAuthClients.name,
    clientDiscoveryId: authOAuthClients.clientDiscoveryId,
  })
    .from(authOAuthConsents)
    .innerJoin(authOAuthClients, eq(authOAuthClients.clientId, authOAuthConsents.clientId))
    .where(eq(authOAuthConsents.userId, userId))
    .all()
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((row) => {
      const approved = approvedScopes(row);
      return {
        clientId: row.clientId,
        client: clientIdentity(row),
        scopes: SCOPES.filter((s) => approved.has(s)),
        mayRefresh: approved.has("offline_access"),
        connectedAt: row.createdAt.getTime(),
      };
    });
}

export interface ConnectRequest {
  client: ClientIdentity;
  callbackHost: string;
  requested: OAuthScope[];
}

const SINGLE_PARAMS = ["client_id", "redirect_uri", "scope", "sig", "exp"] as const;

export async function verifiedOAuthQuery(web: WebAuth, oauthQuery: string): Promise<URLSearchParams | undefined> {
  const { secret } = await web.$context;
  if (!(await verifyOAuthQueryParams(oauthQuery, secret))) return undefined;
  const params = new URLSearchParams(oauthQuery);
  if (SINGLE_PARAMS.some((name) => params.getAll(name).length !== 1)) return undefined;
  return params;
}

export async function describeConnectRequest(web: WebAuth, db: Db, oauthQuery: string): Promise<ConnectRequest | undefined> {
  const params = await verifiedOAuthQuery(web, oauthQuery);
  if (!params) return undefined;
  const client = db.select({ clientId: authOAuthClients.clientId, name: authOAuthClients.name, clientDiscoveryId: authOAuthClients.clientDiscoveryId, disabled: authOAuthClients.disabled })
    .from(authOAuthClients)
    .where(eq(authOAuthClients.clientId, params.get("client_id") ?? ""))
    .get();
  if (!client || client.disabled) return undefined;
  const asked = new Set((params.get("scope") ?? "").split(" "));
  return {
    client: clientIdentity(client),
    callbackHost: new URL(params.get("redirect_uri") ?? "").host,
    requested: OAUTH_SCOPES.filter((s) => asked.has(s)),
  };
}

export function nextAddress(deployment: OAuthDeployment, signed: URLSearchParams, location: string): string {
  const target = new URL(location, deployment.origin);
  if (target.origin === deployment.origin && (target.pathname === OAUTH_LOGIN_PATH || target.pathname === OAUTH_CONSENT_PATH)) {
    return `${target.pathname}${target.search}`;
  }
  const callback = new URL(signed.get("redirect_uri") ?? "");
  if (target.origin === callback.origin && target.pathname === callback.pathname) return target.toString();
  throw new Error("the OAuth provider answered with an address outside the signed request");
}
