import { randomBytes } from "node:crypto";

import { and, eq, gt, lte, ne } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

import type { AppEnv } from "../app.ts";
import type { DbOrTx } from "../repos/command.ts";
import { apiTokens, sessions, users } from "../db/schema.ts";
import { DomainError, jsonError } from "../errors.ts";
import { newId } from "../repos/command.ts";
import { lacks } from "./app_access.ts";
import { isAppToken, resolveApp } from "./apps.ts";
import { expenseTokenMay, isExpenseToken, resolveExpenseToken } from "./expense_tokens.ts";
import { hashToken, resolveToken } from "./tokens.ts";
import { publicOrigin } from "./origin.ts";
import { logRefusal } from "./refusals.ts";
import { userFields, type User } from "./owner.ts";
import { nowMs } from "../time.ts";

export const SESSION_COOKIE = "worthnook_session";
export const REVIEW_ENDPOINT = "/api/v1/mcp/read-only";
// Previews take a request body but never save.
export function isLedgerRead(method: string, path: string) {
  return method === "GET" || (method === "POST" && (path === "/api/v1/budget/preview" || path === "/api/v1/budget/compare" || path === "/api/v1/changes/preview"));
}
const READ_ONLY_PREFIX = "read.";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const RECENT_SESSION_MS = 10 * 60_000;
// A rolling session writes at most once a day.
const ROLL_AFTER_MS = 24 * 60 * 60 * 1000;

export { hashToken };

export interface IssuedSession {
  id: string;
  token: string;
  expiresAt: number;
}

export function createSession(db: DbOrTx, userId: string, userAgent?: string, scope: "owner" | "read-only" = "owner", recovery = false): IssuedSession {
  // The full token, including its scope, is hashed. Existing base64url tokens never contain a dot.
  const token = (scope === "read-only" ? READ_ONLY_PREFIX : "") + randomBytes(32).toString("base64url");
  const id = newId();
  const at = nowMs();
  const expiresAt = at + SESSION_TTL_MS;
  db.delete(sessions).where(lte(sessions.expiresAt, at)).run();
  db.insert(sessions).values({
    id, userId, recovery,
    tokenHash: hashToken(token),
    expiresAt,
    userAgent: userAgent?.slice(0, 200) ?? null,
    createdAt: at,
  }).run();
  return { id, token, expiresAt };
}

export interface LiveSession {
  id: string;
  user: User;
  createdAt: number;
  recovery: boolean;
}

export function signedIn(c: Context<AppEnv>) {
  const session = c.get("session");
  if (!session) throw new DomainError("Log in to continue.", 401, "unauthorized");
  return session;
}

export function active(db: DbOrTx, id: string) {
  const session = db.select({ expiresAt: sessions.expiresAt, disabled: users.disabled }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId)).where(eq(sessions.id, id)).get();
  if (session) return !session.disabled && session.expiresAt > Date.now();
  const token = db.select({ paused: apiTokens.paused, expiresAt: apiTokens.expiresAt })
    .from(apiTokens).where(eq(apiTokens.id, id)).get();
  return token && !token.paused && (token.expiresAt === null || token.expiresAt > Date.now());
}

/** Who is writing, by the name shown in Settings. */
export function actorName(c: Context<AppEnv>) {
  const id = c.get("sessionId");
  return c.get("expenseToken")?.name ?? c.get("app")?.name ?? c.get("session")?.user.name ?? (id && c.get("db").select({ name: apiTokens.name }).from(apiTokens).where(eq(apiTokens.id, id)).get()?.name) ?? null;
}

export function assertLive(db: DbOrTx, session: LiveSession) {
  if (!db.select({ id: sessions.id }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, session.id), gt(sessions.expiresAt, nowMs()), eq(users.disabled, false))).get()) {
    throw new DomainError("Log in again.", 401, "unauthorized");
  }
}

export async function reauthenticate(c: Context<AppEnv>, password?: string, reset = false) {
  const session = signedIn(c);
  const db = c.get("db");
  const row = db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, session.user.id)).get();
  if (password) {
    if (!row?.hash || !await Bun.password.verify(password, row.hash)) {
      logRefusal(c, "wrong_password", { username: session.user.username });
      throw new DomainError("The current password is wrong.", 403, "invalid_credentials");
    }
  } else if (nowMs() - session.createdAt > RECENT_SESSION_MS || (reset && row?.hash && !session.recovery)) {
    throw new DomainError("Enter your current password or log in again.", 403, "reauth_required");
  }
  assertLive(db, session);
  return session;
}

/** The live session for a token, its expiry pushed out when a day has passed since the last push. */
export function resolveSession(db: DbOrTx, token: string): LiveSession | null {
  const at = nowMs();
  const row = db.select({ id: sessions.id, expiresAt: sessions.expiresAt, user: userFields,
    createdAt: sessions.createdAt, recovery: sessions.recovery }).from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(users.disabled, false), eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, at))).get();
  if (!row) return null;
  if (row.expiresAt - at < SESSION_TTL_MS - ROLL_AFTER_MS) {
    db.update(sessions).set({ expiresAt: at + SESSION_TTL_MS }).where(eq(sessions.id, row.id)).run();
  }
  return row;
}

export function deleteSessionByToken(db: DbOrTx, token: string): void {
  db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).run();
}

/** Every session but `keepId`, or all of them. */
export function revokeSessions(db: DbOrTx, userId: string, keepId?: string): void {
  db.delete(sessions).where(and(eq(sessions.userId, userId), keepId ? ne(sessions.id, keepId) : undefined)).run();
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
  return publicOrigin(c).protocol === "https:" || c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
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
  "/api/v1/auth/recovery/login",
  "/api/v1/auth/password-reset",
  "/api/v1/auth/password-reset/check",
  "/api/v1/auth/passkeys/login/options",
  "/api/v1/auth/passkeys/login/verify",
]);

// Only as POST: DELETE on the same shape cancels an invitation, which needs an owner.
const PUBLIC_INVITE_PATHS = new Set(["/api/v1/auth/invites/check", "/api/v1/auth/invites/accept"]);

export function isPublicApi(method: string, path: string) {
  return PUBLIC_API_PATHS.has(path) || (method === "POST" && PUBLIC_INVITE_PATHS.has(path));
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** A cookie-carrying write from another site's page is refused; SameSite=Lax already blocks most, this blocks the rest. */
function crossSiteWrite(c: Context<AppEnv>): boolean {
  if (SAFE_METHODS.has(c.req.method)) return false;
  const origin = c.req.header("origin");
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.origin === publicOrigin(c).origin) return false;
    const forwardedHost = c.req.header("x-forwarded-host")?.split(",")[0]?.trim();
    return !forwardedHost || parsed.host !== forwardedHost;
  } catch {
    return true;
  }
}

function refuseOrigin(c: Context<AppEnv>) {
  const here = c.req.header("origin");
  const expected = publicOrigin(c).origin;
  logRefusal(c, "wrong_origin", { origin: here, expected });
  const advice = c.get("config").publicUrl
    ? `Worthnook is set up for ${expected}, and this page is at ${here}. Open Worthnook at that address, or change WORTHNOOK_PUBLIC_URL on the server.`
    : `This page is at ${here}, but the request reached Worthnook as ${expected}. Set WORTHNOOK_PUBLIC_URL on the server to the address you open.`;
  return jsonError(c, 403, "cross_site_request", advice);
}

/** Resolves the session on every API request; `/api/v1/*` outside the public set needs one unless auth is off. */
export function sessionAuth(requireAuth: boolean, operationNames: (c: Context<AppEnv>) => string[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const path = c.req.path;
    if (!path.startsWith("/api/")) return next();
    const credential = requestCredential(c);
    const tokenAdmin = path === "/api/v1/tokens" || path.startsWith("/api/v1/tokens/");
    const admin = tokenAdmin || path.startsWith("/api/v1/auth/");
    if (admin) c.header("Cache-Control", "no-store");
    const forbidden = () => jsonError(c, 403, "forbidden", "An owner session is required.");
    const unauthorized = () => {
      if (credential?.via !== "bearer") return jsonError(c, 401, "unauthorized", "Log in to continue.");
      logRefusal(c, "unknown_token");
      return jsonError(c, 401, "unauthorized", "This token is wrong, expired or revoked. An owner can create a new one in Worthnook's settings.");
    };
    // Existing session secrets are 43 characters and can start with wnk_ by chance.
    if (credential?.token.startsWith("wnk_") && credential.token.length > 43) {
      if (credential.via !== "bearer") return unauthorized();
      if (isExpenseToken(credential.token)) {
        const token = resolveExpenseToken(c.get("db"), credential.token);
        if (!token) return unauthorized();
        if (token.paused) return jsonError(c, 403, "token_paused", "This token is paused.");
        if (!expenseTokenMay(c.req.method, path)) return jsonError(c, 403, "expenses_only", "This token can only add expenses.");
        c.set("expenseToken", token);
        c.set("sessionId", token.id);
        return next();
      }
      if (isAppToken(credential.token)) {
        const app = resolveApp(c.get("db"), credential.token);
        if (!app) return unauthorized();
        if (app.paused) return jsonError(c, 403, "token_paused", "This token is paused.");
        const missing = lacks(app.access, operationNames(c), Object.keys(c.req.queries()));
        if (!missing) return jsonError(c, 403, "app_access", "Apps can't use this.");
        if (Object.keys(missing).length) {
          return jsonError(c, 403, "app_access", "This app needs more access. The owner can change it in Worthnook.", { needs: missing });
        }
        c.set("app", app);
        c.set("sessionId", app.id);
        return next();
      }
      const token = resolveToken(c.get("db"), credential.token);
      if (!token) return unauthorized();
      if (token.paused) return jsonError(c, 403, "token_paused", "This token is paused.");
      if (admin) return forbidden();
      if (token.scope === "read-only" && path !== REVIEW_ENDPOINT) {
        if (path.startsWith("/api/v1/mcp")) return jsonError(c, 403, "read_only", `This token can only read ledger data. Use it at ${REVIEW_ENDPOINT}.`);
        if (!isLedgerRead(c.req.method, path)) return jsonError(c, 403, "read_only", "This token can only read ledger data.");
      }
      if (token.scope === "full" && path === REVIEW_ENDPOINT) {
        return jsonError(c, 403, "review_token_required", "Use a read-only token.");
      }
      c.set("sessionId", token.id);
      return next();
    }
    if (credential) {
      const session = resolveSession(c.get("db"), credential.token);
      if (session && credential.token.startsWith(READ_ONLY_PREFIX)) {
        const read = (SAFE_METHODS.has(c.req.method) || isLedgerRead(c.req.method, path)) && !admin && !path.startsWith("/api/v1/mcp");
        const logout = path === "/api/v1/auth/logout" && c.req.method === "POST";
        if (credential.via !== "bearer" || !(read || logout || path === REVIEW_ENDPOINT)) {
          return jsonError(c, 403, "read_only", "This token can only read ledger data.");
        }
      } else if (session && credential.via === "bearer" && path === REVIEW_ENDPOINT) {
        return jsonError(c, 403, "review_token_required", "Sign in with read-only scope to use this connection.");
      }
      c.set("session", session);
      c.set("sessionId", session?.id ?? null);
    }
    if (credential?.via !== "bearer" && (admin || credential) && crossSiteWrite(c)) {
      return refuseOrigin(c);
    }
    if (isPublicApi(c.req.method, path)) return next();
    if (admin) {
      const session = c.get("session");
      if (!session) return unauthorized();
      const ownerOnly = tokenAdmin || path.startsWith("/api/v1/auth/invites") || path.startsWith("/api/v1/auth/server") ||
        path.startsWith("/api/v1/auth/members/");
      if (ownerOnly && session.user.role !== "owner") return forbidden();
    }
    if (!requireAuth || c.get("sessionId") !== null) return next();
    return unauthorized();
  };
}
