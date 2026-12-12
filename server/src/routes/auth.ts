import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import {
  claimOwner,
  displayNameField,
  passwordField,
  PASSWORD_MAX_CHARS,
  readOwner,
  setOwnerPassword,
  usernameField,
  verifyLogin,
  verifyOwnerPassword,
} from "../auth/owner.ts";
import {
  clearSessionCookie,
  createSession,
  deleteSessionByToken,
  requestCredential,
  revokeSessions,
  setSessionCookie,
} from "../auth/sessions.ts";
import { DomainError } from "../errors.ts";
import { readSettings } from "../ledger/settings.ts";
import { operation } from "./operation.ts";

export const authRouter = new Hono<AppEnv>();

const setupBody = z.strictObject({
  username: usernameField,
  name: displayNameField.optional(),
  password: passwordField,
});
const loginBody = z.strictObject({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(PASSWORD_MAX_CHARS),
  scope: z.enum(["owner", "read-only"]).default("owner"),
});
const passwordBody = z.strictObject({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_CHARS),
  newPassword: passwordField,
});

operation(authRouter, "GET", "/status", "auth_status",
  "Check setup, login status and display settings.", null, (c) => {
  const db = c.get("db");
  const config = c.get("config");
  const owner = readOwner(db);
  const loggedIn = owner !== null && (!config.requireAuth || c.get("sessionId") !== null);
  const { currencyCode, minorDigits, salaryDay, timezone } = readSettings(db);
  return c.json({
    setupRequired: owner === null,
    loggedIn,
    ...(loggedIn && owner ? { owner: { username: owner.username, name: owner.name } } : {}),
    currencyCode,
    minorDigits,
    salaryDay,
    timezone,
    aiEnabled: config.ai.enabled,
    ...(config.demo ? { demo: config.demo } : {}),
  });
});

operation(authRouter, "POST", "/setup", "setup_owner",
  "Claim a new instance and return the first session.", setupBody, async (c, body) => {
  const db = c.get("db");
  const user = await claimOwner(db, { username: body.username, name: body.name ?? body.username, password: body.password });
  const session = createSession(db, c.req.header("user-agent"));
  setSessionCookie(c, session);
  return c.json({ token: session.token, user }, 201);
});

operation(authRouter, "POST", "/login", "login",
  "Sign in for a token. Read-only sessions are Bearer only. Owner sessions also set a cookie.", loginBody, async (c, body) => {
  const db = c.get("db");
  const user = await verifyLogin(db, body.username, body.password);
  if (!user) throw new DomainError("Wrong username or password.", 401, "invalid_credentials");
  const session = createSession(db, c.req.header("user-agent"), body.scope);
  if (body.scope === "owner") setSessionCookie(c, session);
  return c.json({ token: session.token, user });
});

operation(authRouter, "POST", "/logout", "logout",
  "End this session.", null, (c) => {
  const credential = requestCredential(c);
  if (credential) deleteSessionByToken(c.get("db"), credential.token);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

operation(authRouter, "POST", "/password", "change_password",
  "Change the owner password and revoke other sessions.", passwordBody, async (c, body) => {
  const db = c.get("db");
  if (!(await verifyOwnerPassword(db, body.currentPassword))) {
    throw new DomainError("The current password is wrong.", 403, "invalid_credentials");
  }
  await setOwnerPassword(db, body.newPassword);
  revokeSessions(db, c.get("sessionId"));
  return c.json({ ok: true });
});

operation(authRouter, "GET", "/me", "get_owner",
  "Read the signed-in owner.", null, (c) => {
  const owner = readOwner(c.get("db"));
  if (!owner) throw new DomainError("This server has no owner yet.", 404, "setup_required");
  return c.json(owner);
});
