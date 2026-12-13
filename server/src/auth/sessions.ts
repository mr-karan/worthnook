import { createHash, randomBytes } from "node:crypto";

import { and, eq, gt, lte, ne } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import type { AppEnv } from "../app.ts";
import type { DbOrTx } from "../repos/command.ts";
import { sessions } from "../db/schema.ts";
import { jsonError } from "../errors.ts";
import { newId } from "../repos/command.ts";
import { nowMs } from "../time.ts";

export const SESSION_COOKIE = "worthnook_session";
export const REVIEW_ENDPOINT = "/api/v1/mcp/read-only";
// Preview and compare take a request body but never apply a plan.
export function isLedgerRead(method: string, path: string) {
  return method === "GET" || (method === "POST" && (path === "/api/v1/budget/preview" || path === "/api/v1/budget/compare"));
}
const READ_ONLY_PREFIX = "read.";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// A rolling session writes at most once a day, not on every read.
const ROLL_AFTER_MS = 24 * 60 * 60 * 1000;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface IssuedSession {
  id: string;
  token: string;
  expiresAt: number;
}

export function createSession(db: DbOrTx, userAgent: string | undefined, scope: "owner" | "read-only" = "owner"): IssuedSession {
  // The full token, including its scope, is hashed. Existing base64url tokens never contain a dot.
  const token = (scope === "read-only" ? READ_ONLY_PREFIX : "") + randomBytes(32).toString("base64url");
  const id = newId();
  const at = nowMs();
  const expiresAt = at + SESSION_TTL_MS;
  db.delete(sessions).where(lte(sessions.expiresAt, at)).run();
  db.insert(sessions).values({
    id,
    tokenHash: hashToken(token),
    expiresAt,
    userAgent: userAgent?.slice(0, 200) ?? null,
    createdAt: at,
  }).run();
  return { id, token, expiresAt };
}

/** The live session for a token, its expiry pushed out when a day has passed since the last push. */
export function resolveSession(db: DbOrTx, token: string): { id: string } | null {
  const at = nowMs();
  const row = db.select({ id: sessions.id, expiresAt: sessions.expiresAt }).from(sessions)
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, at))).get();
  if (!row) return null;
  if (row.expiresAt - at < SESSION_TTL_MS - ROLL_AFTER_MS) {
    db.update(sessions).set({ expiresAt: at + SESSION_TTL_MS }).where(eq(sessions.id, row.id)).run();
  }
  return { id: row.id };
}

export function deleteSessionByToken(db: DbOrTx, token: string): void {
  db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).run();
}

/** Every session but `keepId`, or all of them. */
export function revokeSessions(db: DbOrTx, keepId?: string | null): void {
  db.delete(sessions).where(keepId ? ne(sessions.id, keepId) : undefined).run();
}

type Credential = { token: string; via: "bearer" | "cookie" };

/** A Bearer header wins over a cookie, so a native client never trips the browser's origin check. */
export function requestCredential(c: Context<AppEnv>): Credential | null {
  const header = c.req.header("authorization");
  const bearer = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (bearer) return { token: bearer, via: "bearer" };
  const cookie = getCookie(c, SESSION_COOKIE);
  return cookie ? { token: cookie, via: "cookie" } : null;
}

function isHttps(c: Context<AppEnv>): boolean {
  return new URL(c.req.url).protocol === "https:" || c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
}

export function setSessionCookie(c: Context<AppEnv>, session: IssuedSession): void {
  setCookie(c, SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure: isHttps(c),
    expires: new Date(session.expiresAt),
  });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: isHttps(c) });
}

export const PUBLIC_API_PATHS = new Set([
  "/api/v1/openapi.json",
  "/api/v1/health",
  "/api/v1/auth/status",
  "/api/v1/auth/setup",
  "/api/v1/auth/login",
  "/api/v1/auth/logout",
]);

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** A cookie-carrying write from another site's page is refused; SameSite=Lax already blocks most, this blocks the rest. */
function crossSiteWrite(c: Context<AppEnv>): boolean {
  if (SAFE_METHODS.has(c.req.method)) return false;
  const origin = c.req.header("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== (c.req.header("x-forwarded-host") ?? c.req.header("host"));
  } catch {
    return true;
  }
}

/** Resolves the session on every API request; `/api/v1/*` outside the public set needs one unless auth is off. */
export function sessionAuth(requireAuth: boolean): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const path = c.req.path;
    if (!path.startsWith("/api/")) return next();
    const credential = requestCredential(c);
    if (credential) {
      const session = resolveSession(c.get("db"), credential.token);
      if (session && credential.token.startsWith(READ_ONLY_PREFIX)) {
        const read = (SAFE_METHODS.has(c.req.method) || isLedgerRead(c.req.method, path)) && !path.startsWith("/api/v1/auth/");
        const logout = path === "/api/v1/auth/logout" && c.req.method === "POST";
        if (credential.via !== "bearer" || !(read || logout || path === REVIEW_ENDPOINT)) {
          return jsonError(c, 403, "read_only", "This token can only read ledger data.");
        }
      } else if (session && credential.via === "bearer" && path === REVIEW_ENDPOINT) {
        return jsonError(c, 403, "review_token_required", "Sign in with read-only scope to use this connection.");
      }
      if (session && credential.via === "cookie" && crossSiteWrite(c)) {
        return jsonError(c, 403, "cross_site_request", "This request came from another site.");
      }
      c.set("sessionId", session?.id ?? null);
    }
    if (!requireAuth || c.get("sessionId") !== null || PUBLIC_API_PATHS.has(path)) return next();
    return jsonError(c, 401, "unauthorized", "Sign in to continue.");
  };
}
