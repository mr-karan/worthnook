import type { Context, MiddlewareHandler, Next } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { matchedRoutes } from "hono/route";

import type { AppEnv } from "../app.ts";
import { INTERNAL_OAUTH_ACCESS } from "../request_env.ts";
import { verifyKey } from "./keys.ts";
import { oauthDeployment, verifyOAuthAccess } from "./oauth.ts";
import { ROUTE_SCOPES, SESSION_ROUTES, type Scope } from "./scopes.ts";
import { lookupSession, type WebAuth } from "./sessions.ts";
import { jsonError } from "../errors.ts";

// Public without a credential: monitoring, and login before a session exists.
const PUBLIC_PATHS = new Set([
  "/api/v1/health",
  "/api/v1/openapi.json",
  "/api/v1/docs",
  "/api/v1/auth/status",
  "/api/v1/auth/login",
  "/api/v1/auth/logout",
  "/api/v1/auth/setup",
]);

function endpointKey(c: Context<AppEnv>): string | undefined {
  const method = c.req.method === "HEAD" ? "GET" : c.req.method;
  const route = matchedRoutes(c).find((r) => r.method === method);
  return route ? `${route.method} ${route.path}` : undefined;
}

function insufficientScope(c: Context<AppEnv>, requiredScope: Scope, error: string) {
  return jsonError(c, 403, "insufficient_scope", error, { requiredScope });
}

interface ScopedActor {
  kind: "key" | "oauth";
  userId: string;
  scopes: ReadonlySet<Scope>;
}

export function holdsScope(c: Context<AppEnv>, scope: Scope): boolean {
  const scopes = c.get("credentialScopes");
  return scopes === "all" || scopes.has(scope);
}

function unauthorized(c: Context<AppEnv>) {
  return jsonError(c, 401, "unauthorized", "Unauthorized: log in, or send a valid API key.");
}

/**
 * Hono's CSRF check: an unsafe request a browser form can send must come from WORTHNOOK_PUBLIC_URL.
 * JSON needs a CORS preflight, which never lets another origin send a cookie, and the session cookie is SameSite=Strict.
 */
export async function crossSiteRefusal(c: Context<AppEnv>): Promise<Response | undefined> {
  try {
    await csrf({ origin: [...c.get("config").webSession.trustedOrigins] })(c, async () => {});
    return undefined;
  } catch (error) {
    if (!(error instanceof HTTPException)) throw error;
    return jsonError(c, 403, "cross_site_request", "Cross-site request refused.");
  }
}

export const requireTrustedOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS") return next();
  const trusted = c.get("config").webSession.trustedOrigins;
  if (trusted.length === 0) {
    return jsonError(c, 503, "login_unavailable", "Browser login is off. Set WORTHNOOK_PUBLIC_URL to the address people open.");
  }
  const origin = c.req.header("origin");
  if (origin === undefined || !trusted.includes(origin)) {
    return jsonError(c, 403, "origin_refused", "Open Worthnook at the address in WORTHNOOK_PUBLIC_URL and try again.");
  }
  return next();
};

export interface ApiAuthOptions {
  enforce: boolean;
  web: WebAuth | undefined;
}

/**
 * The API credential gate. A key acts as its owner and needs a route scope (a route missing from
 * ROUTE_SCOPES is refused); a session acts as its user with every scope.
 */
export function apiAuth({ enforce, web }: ApiAuthOptions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const path = c.req.path;
    // The web shell and assets load without a credential so login is reachable.
    if (path !== "/api/v1" && !path.startsWith("/api/v1/")) return next();
    if (PUBLIC_PATHS.has(path)) return next();

    const internalOAuth = c.env?.[INTERNAL_OAUTH_ACCESS];
    if (internalOAuth) return oauthInnerRequest(c, next, web, internalOAuth.token);

    const supplied = c.req.header("x-api-key");
    if (supplied === undefined && web && c.req.header("cookie") !== undefined) {
      const session = await lookupSession(web, c.req.raw.headers);
      const userId = session.userId;
      if (userId !== null) {
        return withSessionCookies(c, session.setCookies, () => sessionRequest(c, next, userId));
      }
      // An expired or revoked session: pass on the cookie deletion.
      if (enforce) return withSessionCookies(c, session.setCookies, async () => unauthorized(c));
    }
    const route = endpointKey(c);
    if (route !== undefined && SESSION_ROUTES.has(route)) {
      if (supplied === undefined) return unauthorized(c);
      return jsonError(c, 403, "insufficient_scope", `${route} needs a browser session.`, { requiredScope: null });
    }
    // An open server lets keyless requests through, but a presented key is still bound to its user and scopes.
    if (supplied === undefined) return enforce ? unauthorized(c) : next();
    const key = web ? await verifyKey(web, supplied) : undefined;
    if (!key) return unauthorized(c);
    return scopedRequest(c, next, { kind: "key", ...key });
  };
}

const CREDENTIAL_NAME = { key: "API key", oauth: "connection" } as const;

async function scopedRequest(c: Context<AppEnv>, next: Next, actor: ScopedActor): Promise<Response | void> {
  const route = endpointKey(c);
  const required = route === undefined ? undefined : ROUTE_SCOPES[route];
  if (route === undefined || required === undefined || SESSION_ROUTES.has(route)) {
    return jsonError(c, 403, "insufficient_scope", `No ${CREDENTIAL_NAME[actor.kind]} scope grants ${c.req.method} ${c.req.path}.`, { requiredScope: null });
  }
  if (!actor.scopes.has(required)) {
    return insufficientScope(c, required, `This ${CREDENTIAL_NAME[actor.kind]} lacks the ${required} scope that ${route} needs.`);
  }
  c.set("userId", actor.userId);
  c.set("credentialScopes", actor.scopes);
  await next();
}

async function oauthInnerRequest(c: Context<AppEnv>, next: Next, web: WebAuth | undefined, token: string): Promise<Response | void> {
  if (c.req.header("x-api-key") !== undefined) {
    return jsonError(c, 400, "mixed_credentials", "Send one credential.");
  }
  const deployment = oauthDeployment(c.get("config").webSession);
  if (!web || !deployment) return unauthorized(c);
  const access = await verifyOAuthAccess(web, c.get("db"), deployment, token);
  if (access.kind === "inactive") return unauthorized(c);
  if (access.kind === "no_ledger_scope") {
    return jsonError(c, 403, "insufficient_scope", "This connection holds no read or write scope.", { requiredScope: null });
  }
  return scopedRequest(c, next, { kind: "oauth", userId: access.userId, scopes: access.scopes });
}

async function sessionRequest(
  c: Context<AppEnv>,
  next: Next,
  userId: string,
): Promise<Response | void> {
  const crossSite = await crossSiteRefusal(c);
  if (crossSite) return crossSite;
  c.set("userId", userId);
  await next();
}

async function withSessionCookies(
  c: Context<AppEnv>,
  setCookies: string[],
  run: () => Promise<Response | void>,
): Promise<Response | void> {
  const early = await run();
  const res = early ?? c.res;
  for (const cookie of setCookies) res.headers.append("set-cookie", cookie);
  return early;
}
