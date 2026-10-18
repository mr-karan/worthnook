import { apiKey } from "@better-auth/api-key";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { deleteSessionCookie } from "better-auth/cookies";
import { betterAuth } from "better-auth/minimal";
import { username, USERNAME_ERROR_CODES } from "better-auth/plugins/username";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import type { BetterAuthOptions } from "better-auth";

import type { WebSessionPolicy } from "../config.ts";
import type { Db } from "../db/index.ts";
import {
  authAccounts,
  authApiKeys,
  authOAuthAccessTokens,
  authOAuthClientAssertions,
  authOAuthClientResources,
  authOAuthClients,
  authOAuthConsents,
  authOAuthRefreshTokens,
  authOAuthResources,
  authSessions,
  authUsers,
  authVerifications,
} from "../db/schema.ts";
import { log } from "../log.ts";
import { deleteExpiredSessionAccessTokens, OAUTH_CONSENT_PATH, oauthDeployment, oauthPlugins } from "./oauth.ts";
import {
  currentPasswordHash,
  hashPassword,
  loginPasswordHash,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  verifyPassword,
} from "./passwords.ts";
import {
  hasUsernameCharacters,
  MAX_USERNAME_LENGTH,
  MIN_USERNAME_LENGTH,
  normalizeUsername,
  usernameProblem,
} from "./usernames.ts";

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const SESSION_REFRESH_SECONDS = 24 * 60 * 60;

/** Mounted at the root so the OAuth issuer is the public origin. */
const AUTH_BASE_PATH = "/";

/** Set by the server on every forwarded request, never taken from a client. */
export const CLIENT_IP_HEADER = "x-worthnook-client-ip";

export const LOGIN_RATE_LIMIT = { window: 60, max: 5 } as const;

/** The prefix makes a leaked key recognisable. */
const API_KEY_PREFIX = "wn_";
export const MAX_API_KEY_NAME_LENGTH = 64;
export const MAX_API_KEY_DAYS = 365;

export interface WebAuthInput {
  db: Db;
  policy: WebSessionPolicy;
  secret: string;
  fetchClientMetadata?: ClientMetadataResourceFetch;
}

/** The password hash read before the library verified a sign-in, keyed by request context; the after hook compares it with the stored hash. */
const hashAtSignIn = new WeakMap<object, string>();

export function webAuthOptions({ db, policy, secret, fetchClientMetadata }: WebAuthInput) {
  const oauth = oauthDeployment(policy);
  return {
    appName: "Worthnook",
    // With no trusted origin, a browser can never send this origin, so every
    // cookie-carrying login is refused by the library's origin check.
    baseURL: policy.trustedOrigins[0] ?? "https://login-disabled.invalid",
    basePath: AUTH_BASE_PATH,
    secret,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
        apikey: authApiKeys,
        oauthClient: authOAuthClients,
        oauthResource: authOAuthResources,
        oauthClientResource: authOAuthClientResources,
        oauthAccessToken: authOAuthAccessTokens,
        oauthRefreshToken: authOAuthRefreshTokens,
        oauthConsent: authOAuthConsents,
        oauthClientAssertion: authOAuthClientAssertions,
      },
    }),
    // The email endpoints are off; people can change their password.
    emailAndPassword: {
      enabled: false,
      disableSignUp: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      password: { hash: hashPassword, verify: verifyPassword },
    },
    plugins: [
      username({
        // Rules in usernames.ts. Sign-in lowercases the typed name first, so DEV finds dev.
        minUsernameLength: MIN_USERNAME_LENGTH,
        maxUsernameLength: MAX_USERNAME_LENGTH,
        usernameValidator: hasUsernameCharacters,
        usernameNormalization: normalizeUsername,
        validationOrder: { username: "pre-normalization" },
        displayUsername: false,
      }),
      // Keys go through src/auth/keys.ts only; the library never turns a key into a session.
      apiKey({
        apiKeyHeaders: "x-api-key",
        defaultPrefix: API_KEY_PREFIX,
        requireName: true,
        maximumNameLength: MAX_API_KEY_NAME_LENGTH,
        enableMetadata: false,
        enableSessionForAPIKeys: false,
        keyExpiration: { defaultExpiresIn: null, minExpiresIn: 1, maxExpiresIn: MAX_API_KEY_DAYS },
        // The library default of ten requests a day is too low for a household client.
        rateLimit: { enabled: false },
      }),
      ...oauthPlugins(oauth, fetchClientMetadata),
    ],
    user: { changeEmail: { enabled: false }, deleteUser: { enabled: false } },
    account: { accountLinking: { enabled: false } },
    session: { expiresIn: SESSION_TTL_SECONDS, updateAge: SESSION_REFRESH_SECONDS },
    trustedOrigins: policy.trustedOrigins,
    rateLimit: {
      enabled: true,
      storage: "memory",
      customRules: { "/sign-in/username": LOGIN_RATE_LIMIT, "/change-password": LOGIN_RATE_LIMIT },
    },
    advanced: {
      useSecureCookies: policy.secureCookies,
      cookiePrefix: "worthnook",
      defaultCookieAttributes: { sameSite: "strict", httpOnly: true, path: "/" },
      // The library skips its origin check under a test runner; force it so tests hit the production check.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      // Written from the socket address or trusted proxy, so a client cannot pick its bucket.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/username") return;
        const body: unknown = ctx.body;
        if (typeof body !== "object" || body === null) return;
        const { username, password } = body as Record<string, unknown>;
        if (typeof username !== "string" || typeof password !== "string") return;
        // Hash even for an unknown, malformed or passwordless user, so every failure costs the same and answers the same.
        const stored = usernameProblem(username) ? undefined : loginPasswordHash(db, normalizeUsername(username));
        if (stored === undefined) {
          await hashPassword(password);
          throw APIError.from("UNAUTHORIZED", USERNAME_ERROR_CODES.INVALID_USERNAME_OR_PASSWORD);
        }
        hashAtSignIn.set(ctx.context, stored);
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/username") return;
        const created = ctx.context.newSession;
        if (!created) return;
        // user:passwd writes the new hash before ending sessions, so a hash changed since the check means this login proved the old password.
        if (hashAtSignIn.get(ctx.context) === currentPasswordHash(db, created.user.id)) return;
        await ctx.context.internalAdapter.deleteSession(created.session.token);
        deleteSessionCookie(ctx);
        throw APIError.from("UNAUTHORIZED", USERNAME_ERROR_CODES.INVALID_USERNAME_OR_PASSWORD);
      }),
    },
    // Log the library's message only, never arguments (they can hold query parameters). Not "warn", "error" or "debug":
    // at those the library also prints every refused request through its own console logger.
    logger: {
      level: "info",
      log: (level, message) => log[level]("auth_library", { message }),
    },
    // An unknown client or callback lands on the consent page, which says so.
    onAPIError: { errorURL: `${oauth?.origin ?? ""}${OAUTH_CONSENT_PATH}` },
    telemetry: { enabled: false },
  } satisfies BetterAuthOptions;
}

export function createWebAuth(input: WebAuthInput) {
  return betterAuth(webAuthOptions(input));
}

export type WebAuth = ReturnType<typeof createWebAuth>;

/** The library endpoints the routes forward to; nothing else is reachable. */
export type AuthEndpoint =
  | "/sign-in/username"
  | "/sign-out"
  | "/change-password"
  | "/oauth2/authorize"
  | "/oauth2/token"
  | "/oauth2/register"
  | "/oauth2/revoke"
  | "/oauth2/consent"
  | "/oauth2/continue";

export function authEndpointUrl(auth: WebAuth, endpoint: AuthEndpoint): string {
  return `${auth.options.baseURL}${endpoint}`;
}

export interface SessionLookup {
  userId: string | null;
  setCookies: string[];
}

/** Reads the row every time, so a revoked session fails at once. */
export async function lookupSession(auth: WebAuth, headers: Headers): Promise<SessionLookup> {
  const result = await auth.api.getSession({ headers, returnHeaders: true });
  return { userId: result.response?.user.id ?? null, setCookies: result.headers.getSetCookie() };
}

export async function endAllSessions(auth: WebAuth, db: Db, userId: string): Promise<void> {
  deleteExpiredSessionAccessTokens(db, userId);
  const context = await auth.$context;
  await context.internalAdapter.deleteUserSessions(userId);
}
