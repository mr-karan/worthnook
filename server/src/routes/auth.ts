import { Hono, type Context } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { crossSiteRefusal } from "../auth/middleware.ts";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, anyUserCanLogIn } from "../auth/passwords.ts";
import {
  authEndpointUrl,
  CLIENT_IP_HEADER,
  endAllSessions,
  lookupSession,
  type AuthEndpoint,
  type WebAuth,
} from "../auth/sessions.ts";
import { consentIdsByUser, deleteCodeOutsideConsent, endOAuthConnections, nextAddress, oauthDeployment, verifiedOAuthQuery } from "../auth/oauth.ts";
import { createLogin, findUser, isInstallClaimed } from "../auth/users.ts";
import { DomainError, jsonError } from "../errors.ts";
import { log } from "../log.ts";
import { clientAddress } from "../middleware/rate_limit.ts";
import { readJson, registerContracts, createdJson } from "./_fields.ts";
import { displayNameField, userResponse } from "./users.ts";

export const authRouter = new Hono<AppEnv>();

const statusResponse = z.strictObject({
  loginEnabled: z.boolean(),
  setupRequired: z.boolean(),
  demo: z.strictObject({ username: z.string().min(1), password: z.string().min(1) }).optional(),
});
const loginSchema = z.strictObject({
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  oauthQuery: z.string().min(1).max(8192).optional(),
});
const changePasswordSchema = z.strictObject({
  currentPassword: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
});
const setupSchema = z.strictObject({
  username: z.string().min(1).max(128),
  name: displayNameField,
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});
const emptySchema = z.strictObject({});
const signedInResponse = z.object({ user: z.object({ id: z.string() }) });
const resumedResponse = z.object({ redirect: z.literal(true), url: z.string() });
const okResponse = z.strictObject({ ok: z.literal(true) });

const FORWARDED_HEADERS = ["cookie", "origin", "referer", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "user-agent"];

function requireWeb(c: Context<AppEnv>): WebAuth {
  const web = c.get("web");
  if (!web) throw new DomainError("Browser login is not configured on this server.", 503, "login_unavailable");
  return web;
}

function forward(c: Context<AppEnv>, web: WebAuth, endpoint: AuthEndpoint, body: unknown): Promise<Response> {
  const headers = new Headers({ "content-type": "application/json" });
  for (const name of FORWARDED_HEADERS) {
    const value = c.req.header(name);
    if (value !== undefined) headers.set(name, value);
  }
  const address = clientAddress(c, c.get("config").trustProxy);
  if (address) headers.set(CLIENT_IP_HEADER, address);
  return web.handler(new Request(authEndpointUrl(web, endpoint), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }));
}

/** Answer with `body` and the cookies the library set, and nothing else it said. */
function withCookiesFrom(upstream: { headers: Headers }, body: unknown, status: 200 | 400 | 401 | 403 | 429 = 200): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const cookie of upstream.headers.getSetCookie()) headers.append("set-cookie", cookie);
  const retryAfter = upstream.headers.get("x-retry-after");
  if (retryAfter !== null) headers.set("retry-after", retryAfter);
  return new Response(JSON.stringify(body), { status, headers });
}

function refusal(upstream: Response): Response {
  if (upstream.status === 400) {
    return withCookiesFrom(upstream, {
      error: "Check the authentication details and try again.", code: "invalid_auth_request",
    }, 400);
  }
  if (upstream.status === 401) {
    // One answer for an unknown username, a user with no password and a
    // wrong password, so a caller cannot tell which usernames can log in.
    return withCookiesFrom(upstream, { error: "Wrong username or password.", code: "invalid_credentials" }, 401);
  }
  if (upstream.status === 429) {
    return withCookiesFrom(upstream, { error: "Too many attempts to log in. Wait a minute, then try again.", code: "rate_limited" }, 429);
  }
  if (upstream.status === 403) {
    log.warn("auth_origin_refused");
    return withCookiesFrom(upstream, {
      error: "The server refuses login from this address. Its WORTHNOOK_PUBLIC_URL must be the address in the browser.",
      code: "origin_refused",
    }, 403);
  }
  throw new Error(`the session library answered HTTP ${upstream.status}`);
}

authRouter.get("/status", (c) => {
  const demo = c.get("config").demo;
  c.header("cache-control", "no-store");
  return c.json({
    loginEnabled: c.get("web") !== undefined && anyUserCanLogIn(c.get("db")),
    setupRequired: !isInstallClaimed(c.get("db")),
    ...(demo ? { demo } : {}),
  } satisfies z.infer<typeof statusResponse>);
});

authRouter.post("/login", async (c) => {
  const { oauthQuery, ...body } = loginSchema.parse(await readJson(c));
  const web = requireWeb(c);
  // The library's origin check covers only cookie-carrying requests, so a
  // cross-site form login meets Hono's check here first.
  const crossSite = await crossSiteRefusal(c);
  if (crossSite) return crossSite;
  if (oauthQuery !== undefined) return connectLogin(c, web, body, oauthQuery);
  const upstream = await forward(c, web, "/sign-in/username", body);
  if (!upstream.ok) return refusal(upstream);
  // The library's body carries the session token; it never reaches script.
  const signedIn = signedInResponse.parse(await upstream.json());
  const user = findUser(c.get("db"), signedIn.user.id);
  if (!user) throw new Error("a session was created for a user that does not exist");
  return withCookiesFrom(upstream, { user });
});

async function connectLogin(c: Context<AppEnv>, web: WebAuth, body: { username: string; password: string }, oauthQuery: string) {
  const deployment = oauthDeployment(c.get("config").webSession);
  const signed = await verifiedOAuthQuery(web, oauthQuery);
  if (!deployment || !signed) {
    return jsonError(c, 400, "invalid_oauth_request", "This connection request is not valid or has expired. Start again from your assistant.");
  }
  const db = c.get("db");
  const consentBefore = consentIdsByUser(db, signed.get("client_id") ?? "");
  const upstream = await forward(c, web, "/sign-in/username", { ...body, oauth_query: oauthQuery });
  if (!upstream.ok) return refusal(upstream);
  const resumed = resumedResponse.parse(await upstream.json());
  await deleteCodeOutsideConsent(web, db, resumed.url, consentBefore);
  return withCookiesFrom(upstream, { next: nextAddress(deployment, signed, resumed.url) });
}

const SETUP_COMPLETE = "This Worthnook already has an admin. Log in instead.";

authRouter.post("/setup", async (c) => {
  const draft = setupSchema.parse(await readJson(c));
  const db = c.get("db");
  if (isInstallClaimed(db)) return jsonError(c, 409, "setup_complete", SETUP_COMPLETE);
  const result = await createLogin(db, draft, { role: "admin", precondition: "install_unclaimed" });
  switch (result.kind) {
    case "created":
      log.info("setup_completed", { userId: result.user.id });
      return createdJson(c, `/api/v1/admin/users/${result.user.id}`, { user: result.user });
    case "invalid":
      return jsonError(c, 400, "invalid_login", result.problem, { field: result.field });
    case "install_claimed":
    case "username_taken":
      return jsonError(c, 409, "setup_complete", SETUP_COMPLETE);
  }
});

authRouter.post("/logout", async (c) => {
  emptySchema.parse(await readJson(c, true));
  const web = requireWeb(c);
  // A non-browser client sends no Origin, which the library refuses on a cookie request. A forged logout only
  // ends a session, and SameSite=Strict keeps cross-site POSTs cookieless, so no Origin, no cross-site
  // Sec-Fetch-Site and a live cookie signs out through the library directly.
  const originless = c.req.header("origin") === undefined && c.req.header("sec-fetch-site") !== "cross-site";
  if (originless && (await lookupSession(web, c.req.raw.headers)).userId !== null) {
    return withCookiesFrom(await web.api.signOut({ headers: c.req.raw.headers, returnHeaders: true }), { ok: true });
  }
  const crossSite = await crossSiteRefusal(c);
  if (crossSite) return crossSite;
  const upstream = await forward(c, web, "/sign-out", {});
  if (!upstream.ok) return refusal(upstream);
  return withCookiesFrom(upstream, { ok: true });
});

export const ownPasswordRouter = new Hono<AppEnv>();

// Ends the user's other sessions and their assistant connections; API keys stay.
ownPasswordRouter.put("/me/password", async (c) => {
  const body = changePasswordSchema.parse(await readJson(c));
  const web = requireWeb(c);
  const userId = c.get("userId");
  if (userId === null) return jsonError(c, 401, "unauthorized", "Not logged in.");
  const upstream = await forward(c, web, "/change-password", { ...body, revokeOtherSessions: true });
  if (upstream.status === 400) {
    const error = z.object({ code: z.string() }).safeParse(await upstream.json().catch(() => null));
    if (error.success && error.data.code === "INVALID_PASSWORD") {
      return withCookiesFrom(upstream, { error: "Current password is incorrect.", code: "invalid_password" }, 400);
    }
    return refusal(upstream);
  }
  if (!upstream.ok) return refusal(upstream);
  endOAuthConnections(c.get("db"), userId);
  return withCookiesFrom(upstream, { ok: true });
});

authRouter.post("/logout-everywhere", async (c) => {
  emptySchema.parse(await readJson(c, true));
  const web = requireWeb(c);
  const userId = c.get("userId");
  if (userId === null) return jsonError(c, 401, "unauthorized", "Not logged in.");
  await endAllSessions(web, c.get("db"), userId);
  // Signing out a session that no longer exists still expires the cookie.
  const upstream = await forward(c, web, "/sign-out", {});
  if (!upstream.ok) return refusal(upstream);
  return withCookiesFrom(upstream, { ok: true });
});

registerContracts("/api/v1/auth", {
  "GET /status": { responses: { 200: statusResponse } },
  "POST /setup": {
    summary: "Create the first admin",
    description: "Public while no user exists. Requires an Origin in WORTHNOOK_PUBLIC_URL. Creates the first admin atomically; setup closes once any user exists. The browser then logs in normally.",
    body: setupSchema,
    responses: { 201: z.strictObject({ user: userResponse }) },
    errors: {
      400: { description: "A field is malformed or refused.", codes: ["validation_failed", "invalid_json", "invalid_login"], fields: { field: z.enum(["username", "name", "password"]).optional() } },
      403: { description: "The Origin is not trusted.", codes: ["origin_refused"] },
      409: { description: "A user already exists.", codes: ["setup_complete"] },
      429: { description: "Too many attempts from this address.", codes: ["rate_limited"] },
      503: { description: "Browser login is off.", codes: ["login_unavailable"] },
    },
  },
  "POST /login": {
    description: "With oauthQuery, the login resumes an assistant's connection request and answers with the next address instead of the user.",
    body: loginSchema,
    responses: { 200: z.union([z.strictObject({ user: userResponse }), z.strictObject({ next: z.string() })]) },
  },
  "POST /logout": { body: emptySchema, optionalBody: true, responses: { 200: okResponse } },
  "POST /logout-everywhere": { body: emptySchema, optionalBody: true, responses: { 200: okResponse } },
});

registerContracts("/api/v1/users", {
  "PUT /me/password": { summary: "Change your own password",
    description: "Session only. Needs the current password. Ends your other browser sessions and assistant connections; this browser gets a fresh session and your API keys keep working.",
    body: changePasswordSchema, responses: { 200: okResponse },
    errors: { 400: { description: "The current password is wrong, or a field is malformed.", codes: ["invalid_password", "validation_failed", "invalid_json"] } } },
});
