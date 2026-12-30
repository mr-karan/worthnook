import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import {
  createUser, currentPassword, hashPassword, passwordField, PASSWORD_MAX_CHARS, readOwner,
  replaceCodes, signup, userFields, usernameField, verifyLogin,
} from "../auth/owner.ts";
import { deviceName } from "../auth/device_name.ts";
import { logRefusal } from "../auth/refusals.ts";
import {
  assertLive, clearSessionCookie, createSession, deleteSessionByToken, hashToken, reauthenticate,
  RECENT_SESSION_MS, requestCredential, revokeSessions, SESSION_TTL_MS, setSessionCookie, signedIn,
} from "../auth/sessions.ts";
import { passkeys, recoveryCodes, sessions, users } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { currencyLocked, readSettings } from "../ledger/settings.ts";
import { type DbOrTx, notifyObservers } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { ownerConfig } from "../server_settings.ts";
import { pushRouter } from "./push.ts";
import { serverSettingsRouter } from "./server_settings.ts";
import { householdRouter } from "./household.ts";
import { operation } from "./operation.ts";
import { passkeysRouter } from "./passkeys.ts";
import { cancelResets, passwordResetsRouter } from "./password_resets.ts";

export const authRouter = new Hono<AppEnv>();
authRouter.route("/", householdRouter);
authRouter.route("/", passwordResetsRouter);
authRouter.route("/passkeys", passkeysRouter);
authRouter.route("/server", serverSettingsRouter);
authRouter.route("/push", pushRouter);

const usernameInUse = (db: DbOrTx, username: string) =>
  db.select({ username: users.username }).from(users).where(eq(users.username, username)).get()?.username;

operation(authRouter, "GET", "/status", "auth_status",
  "Check setup, login status and display settings.", null, c => {
    const db = c.get("db");
    const config = c.get("config");
    const session = c.get("session");
    const user = session?.user ?? (!config.requireAuth ? readOwner(db) : null);
    const hasPasskeys = !!db.select({ id: passkeys.id }).from(passkeys)
      .where(user ? eq(passkeys.userId, user.id) : undefined).get();
    const hasPassword = user && db.select({ present: sql<number>`${users.passwordHash} is not null` })
      .from(users).where(eq(users.id, user.id)).get()?.present;
    const { currencyCode, minorDigits, salaryDay, timezone } = readSettings(db);
    return c.json({
      setupRequired: !db.select({ id: users.id }).from(users).get(),
      loggedIn: !!user, passkeysAvailable: true, hasPasskeys,
      ...(user ? { user, owner: { username: user.username, name: user.name }, hasPassword: !!hasPassword,
        recoverySession: !!session?.recovery && nowMs() - session.createdAt <= RECENT_SESSION_MS, authenticated: !!session } : {}),
      currencyCode, minorDigits, salaryDay, timezone, currencyLocked: currencyLocked(db), aiEnabled: ownerConfig(db, config).ai.enabled,
      ...(config.demo ? { demo: config.demo } : {}),
    });
  });

operation(authRouter, "POST", "/setup", "setup_owner",
  "Claim a new instance and return the first session.", signup, async (c, input) => {
    const db = c.get("db");
    const hash = await hashPassword(input.password);
    const { session, user, codes } = db.transaction(tx => {
      if (tx.select({ id: users.id }).from(users).get()) {
        throw new DomainError("This server already has an owner.", 409, "already_setup");
      }
      const user = createUser(tx, input, hash, "owner");
      return { user, session: createSession(tx, user.id, c.req.header("user-agent")), codes: replaceCodes(tx, user.id) };
    }, { behavior: "immediate" });
    setSessionCookie(c, session);
    return c.json({ token: session.token, user, recoveryCodes: codes }, 201);
  });

operation(authRouter, "POST", "/login", "login", "Sign in. Read-only sessions are Bearer only.",
  z.strictObject({
    username: z.string().trim().toLowerCase().min(1).max(64),
    password: z.string().min(1).max(PASSWORD_MAX_CHARS),
    scope: z.enum(["owner", "read-only"]).default("owner"),
  }), async (c, body) => {
    const db = c.get("db");
    const verified = await verifyLogin(db, body.username, body.password);
    const { user, session } = db.transaction(tx => {
      const user = verified?.passwordHash && tx.select(userFields).from(users).where(and(
        eq(users.id, verified.id), eq(users.disabled, false), eq(users.passwordHash, verified.passwordHash),
      )).get();
      if (!user) {
        const username = usernameInUse(tx, body.username);
        logRefusal(c, username ? "wrong_password" : "unknown_username", { username });
        throw new DomainError("Wrong username or password.", 401, "invalid_credentials");
      }
      return { user, session: createSession(tx, user.id, c.req.header("user-agent"), body.scope) };
    }, { behavior: "immediate" });
    if (body.scope === "owner") setSessionCookie(c, session);
    return c.json({ token: session.token, user });
  });

operation(authRouter, "POST", "/logout", "logout", "End this session.", z.strictObject({}), c => {
  const credential = requestCredential(c);
  if (credential) deleteSessionByToken(c.get("db"), credential.token);
  clearSessionCookie(c);
  return c.json({ ok: true });
}, { optionalBody: true });

operation(authRouter, "POST", "/password", "change_password", "Change your password and revoke other sessions.",
  z.strictObject({ currentPassword, newPassword: passwordField }), async (c, body) => {
    const session = await reauthenticate(c, body.currentPassword, true);
    const passwordHash = await hashPassword(body.newPassword);
    c.get("db").transaction(tx => {
      assertLive(tx, session);
      tx.update(users).set({ passwordHash, updatedAt: nowMs() }).where(eq(users.id, session.user.id)).run();
      tx.update(sessions).set({ recovery: false }).where(eq(sessions.id, session.id)).run();
      revokeSessions(tx, session.user.id, session.id);
      cancelResets(tx, session.user.id);
    }, { behavior: "immediate" });
    return c.json({ ok: true });
  });

operation(authRouter, "GET", "/me", "get_user", "Read the signed-in user.", null, c => c.json(signedIn(c).user));

// Everyone shares one login on the demo, so its list would show strangers to each other.
authRouter.use("/sessions/*", async (c, next) => {
  if (c.get("config").demo) throw new DomainError("The demo doesn't list devices.", 403, "demo");
  await next();
});

operation(authRouter, "GET", "/sessions", "list_sessions", "List the devices where you are signed in, this one first.", null, c => {
  const current = signedIn(c);
  const rows = c.get("db").select({ id: sessions.id, userAgent: sessions.userAgent, createdAt: sessions.createdAt, expiresAt: sessions.expiresAt })
    .from(sessions).where(and(eq(sessions.userId, current.user.id), gt(sessions.expiresAt, nowMs()))).orderBy(desc(sessions.expiresAt)).all();
  // Use moves the expiry on, at most once a day, so it also tells the day a session was last used.
  return c.json({ sessions: rows.map(({ userAgent, expiresAt, ...row }) => ({
    ...row, device: deviceName(userAgent), lastUsedAt: expiresAt - SESSION_TTL_MS, current: row.id === current.id,
  })).sort((a, b) => Number(b.current) - Number(a.current)) });
});

operation(authRouter, "DELETE", "/sessions/:id", "end_session", "Sign out one of your devices.", null, c => {
  const db = c.get("db");
  const ended = db.delete(sessions).where(and(eq(sessions.id, c.req.param("id")), eq(sessions.userId, signedIn(c).user.id)))
    .returning({ id: sessions.id }).get();
  if (!ended) throw new DomainError("That device is already logged out.", 404, "session_not_found");
  // Ends that device's event stream, so its open page closes.
  notifyObservers(db);
  return c.json({ deleted: true });
});

operation(authRouter, "DELETE", "/sessions", "end_other_sessions", "Sign out all your other devices and keep this one.", null, c => {
  const db = c.get("db");
  const { id, user } = signedIn(c);
  revokeSessions(db, user.id, id);
  notifyObservers(db);
  return c.json({ deleted: true });
});

operation(authRouter, "POST", "/recovery/regenerate", "regenerate_recovery_codes",
  "Replace unused recovery codes.", z.strictObject({ currentPassword }), async (c, body) => {
    const session = await reauthenticate(c, body.currentPassword);
    const codes = c.get("db").transaction(tx => replaceCodes(tx, session.user.id));
    return c.json({ recoveryCodes: codes });
  }, { optionalBody: true });

operation(authRouter, "POST", "/recovery/login", "recovery_login", "Sign in with one recovery code.",
  z.strictObject({ username: usernameField, code: z.string().trim().toUpperCase().min(1).max(64) }), (c, body) => {
    // People type codes without the dashes, or with spaces.
    const code = body.code.replace(/[^A-Z0-9]/g, "").replace(/.{4}(?=.)/g, "$&-");
    const { user, session } = c.get("db").transaction(tx => {
      const user = tx.select(userFields).from(users).where(and(eq(users.username, body.username), eq(users.disabled, false))).get();
      const used = user && tx.update(recoveryCodes).set({ usedAt: nowMs() }).where(and(
        eq(recoveryCodes.userId, user.id), eq(recoveryCodes.codeHash, hashToken(code)), isNull(recoveryCodes.usedAt),
      )).returning({ id: recoveryCodes.id }).get();
      if (!user || !used) {
        logRefusal(c, user ? "wrong_recovery_code" : "unknown_username", { username: usernameInUse(tx, body.username) });
        throw new DomainError("Wrong username or recovery code.", 401, "invalid_credentials");
      }
      return { user, session: createSession(tx, user.id, c.req.header("user-agent"), "owner", true) };
    }, { behavior: "immediate" });
    setSessionCookie(c, session);
    return c.json({ user, token: session.token });
  });
