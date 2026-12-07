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
import { readJson } from "./_fields.ts";

export const authRouter = new Hono<AppEnv>();

const setupBody = z.strictObject({
  username: usernameField,
  name: displayNameField.optional(),
  password: passwordField,
});
const loginBody = z.strictObject({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(PASSWORD_MAX_CHARS),
});
const passwordBody = z.strictObject({
  currentPassword: z.string().min(1).max(PASSWORD_MAX_CHARS),
  newPassword: passwordField,
});

authRouter.get("/status", (c) => {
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

authRouter.post("/setup", async (c) => {
  const db = c.get("db");
  const body = setupBody.parse(await readJson(c));
  const user = await claimOwner(db, { username: body.username, name: body.name ?? body.username, password: body.password });
  const session = createSession(db, c.req.header("user-agent"));
  setSessionCookie(c, session);
  return c.json({ token: session.token, user }, 201);
});

authRouter.post("/login", async (c) => {
  const db = c.get("db");
  const body = loginBody.parse(await readJson(c));
  const user = await verifyLogin(db, body.username, body.password);
  if (!user) throw new DomainError("Wrong username or password.", 401, "invalid_credentials");
  const session = createSession(db, c.req.header("user-agent"));
  setSessionCookie(c, session);
  return c.json({ token: session.token, user });
});

authRouter.post("/logout", (c) => {
  const credential = requestCredential(c);
  if (credential) deleteSessionByToken(c.get("db"), credential.token);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

authRouter.post("/password", async (c) => {
  const db = c.get("db");
  const body = passwordBody.parse(await readJson(c));
  if (!(await verifyOwnerPassword(db, body.currentPassword))) {
    throw new DomainError("The current password is wrong.", 403, "invalid_credentials");
  }
  await setOwnerPassword(db, body.newPassword);
  revokeSessions(db, c.get("sessionId"));
  return c.json({ ok: true });
});

authRouter.get("/me", (c) => {
  const owner = readOwner(c.get("db"));
  if (!owner) throw new DomainError("This server has no owner yet.", 404, "setup_required");
  return c.json(owner);
});
