import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { and, count, eq, gt, isNull, lte } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { publicOrigin } from "../auth/origin.ts";
import { currentPassword, userFields } from "../auth/owner.ts";
import { logRefusal } from "../auth/refusals.ts";
import { assertLive, createSession, reauthenticate, setSessionCookie, signedIn, type LiveSession } from "../auth/sessions.ts";
import type { Db } from "../db/index.ts";
import { challenges, passkeys, users } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { newId } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { nameField } from "./_fields.ts";
import { operation } from "./operation.ts";

export const passkeysRouter = new Hono<AppEnv>();
const fields = { id: passkeys.id, name: passkeys.name, createdAt: passkeys.createdAt, lastUsedAt: passkeys.lastUsedAt };
const invalid = () => new DomainError("Could not verify this passkey. Please start again.", 401, "invalid_passkey");
const missing = () => new DomainError("Passkey not found.", 404, "passkey_not_found");

function relyingParty(c: Context<AppEnv>) {
  const url = publicOrigin(c);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new DomainError("Use HTTPS to log in with a passkey.", 400, "https_required");
  }
  return { expectedOrigin: url.origin, expectedRPID: url.hostname, requireUserVerification: true };
}

function issue(db: Db, challenge: string, session?: LiveSession) {
  return db.transaction(tx => {
    const now = nowMs();
    const purpose = session ? "register" : "login";
    tx.delete(challenges).where(lte(challenges.expiresAt, now)).run();
    if (tx.select({ n: count() }).from(challenges).where(eq(challenges.purpose, purpose)).get()!.n >= 512) {
      throw new DomainError("Too many pending sign-ins. Try again in five minutes.", 503, "challenge_limit");
    }
    if (session) assertLive(tx, session);
    const id = newId();
    tx.insert(challenges).values({
      id, challenge, purpose, userId: session?.user.id,
      sessionId: session?.id, createdAt: now, expiresAt: now + 300_000,
    }).run();
    return id;
  }, { behavior: "immediate" });
}

// Commit consumption before async verification so even a failed attempt spends the challenge.
function consume(db: Db, id: string, session?: LiveSession) {
  const row = db.transaction(tx => tx.delete(challenges).where(and(
    eq(challenges.id, id), gt(challenges.expiresAt, nowMs()), eq(challenges.purpose, session ? "register" : "login"),
    session ? eq(challenges.sessionId, session.id) : isNull(challenges.sessionId),
    session ? eq(challenges.userId, session.user.id) : isNull(challenges.userId),
  )).returning().get(), { behavior: "immediate" });
  if (!row) throw invalid();
  return row.challenge;
}

const base64 = z.string().min(1).regex(/^[\w-]+$/);
const credential = z.strictObject({
  id: base64, rawId: base64, type: z.literal("public-key"),
  authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
  clientExtensionResults: z.record(z.string(), z.unknown()),
});
const register = credential.extend({
  response: z.strictObject({
    clientDataJSON: base64, attestationObject: base64, authenticatorData: base64.optional(),
    transports: z.array(z.string().max(40)).max(16).optional(), publicKeyAlgorithm: z.int().optional(), publicKey: base64.optional(),
  }),
});
const login = credential.extend({
  response: z.strictObject({ clientDataJSON: base64, authenticatorData: base64, signature: base64, userHandle: base64.optional() }),
});

operation(passkeysRouter, "POST", "/register/options", "passkey_registration_options", "Begin adding a passkey.",
  z.strictObject({ currentPassword }), async (c, body) => {
    const db = c.get("db");
    const session = await reauthenticate(c, body.currentPassword);
    const { user } = session;
    const options = await generateRegistrationOptions({
      rpName: "Worthnook", rpID: relyingParty(c).expectedRPID,
      userID: new TextEncoder().encode(user.id), userName: user.username, userDisplayName: user.name,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      excludeCredentials: db.select({ id: passkeys.credentialId }).from(passkeys).where(eq(passkeys.userId, user.id)).all(),
    });
    return c.json({ options, challengeId: issue(db, options.challenge, session) });
  }, { optionalBody: true });

operation(passkeysRouter, "POST", "/register/verify", "create_passkey", "Verify and save a new passkey.",
  z.strictObject({ challengeId: z.uuid(), response: register, name: nameField.default("Passkey"), currentPassword }), async (c, body) => {
    const db = c.get("db");
    const session = await reauthenticate(c, body.currentPassword);
    const expectedChallenge = consume(db, body.challengeId, session);
    const result = await verifyRegistrationResponse({ ...relyingParty(c), expectedChallenge, response: body.response })
      .catch(() => null);
    if (!result?.verified) throw invalid();
    const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
    if (credential.id !== body.response.id || credential.id !== body.response.rawId) throw invalid();
    const row = db.transaction(tx => {
      assertLive(tx, session);
      return tx.insert(passkeys).values({
        id: newId(), userId: session.user.id, credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString("base64url"), counter: credential.counter,
        transports: credential.transports, deviceType: credentialDeviceType, backedUp: credentialBackedUp, name: body.name,
      }).onConflictDoNothing().returning(fields).get();
    }, { behavior: "immediate" });
    if (!row) throw new DomainError("This passkey is already registered.", 409, "duplicate_passkey");
    return c.json(row, 201);
  });

operation(passkeysRouter, "POST", "/login/options", "passkey_login_options", "Begin signing in with a discoverable passkey.",
  z.strictObject({}), async c => {
    const options = await generateAuthenticationOptions({ rpID: relyingParty(c).expectedRPID, userVerification: "required" });
    return c.json({ options, challengeId: issue(c.get("db"), options.challenge) });
  }, { optionalBody: true });

operation(passkeysRouter, "POST", "/login/verify", "passkey_login", "Sign in with a verified passkey.",
  z.strictObject({ challengeId: z.uuid(), response: login }), async (c, { challengeId, response }) => {
    const db = c.get("db");
    const refused = () => {
      logRefusal(c, "wrong_passkey");
      return invalid();
    };
    const expectedChallenge = consume(db, challengeId);
    const key = db.select().from(passkeys).where(eq(passkeys.credentialId, response.id)).get();
    if (!key || response.rawId !== response.id ||
        (response.response.userHandle && response.response.userHandle !== Buffer.from(key.userId).toString("base64url"))) throw refused();
    const result = await verifyAuthenticationResponse({
      ...relyingParty(c), expectedChallenge, response,
      credential: { id: key.credentialId, publicKey: Buffer.from(key.publicKey, "base64url"), counter: key.counter },
    }).catch(() => null);
    if (!result?.verified) throw refused();
    const { newCounter, credentialBackedUp } = result.authenticationInfo;
    const { user, session } = db.transaction(tx => {
      const user = tx.select(userFields).from(users).where(and(eq(users.id, key.userId), eq(users.disabled, false))).get();
      const saved = tx.update(passkeys).set({ counter: newCounter, lastUsedAt: nowMs(), backedUp: credentialBackedUp })
        .where(and(eq(passkeys.id, key.id), eq(passkeys.counter, key.counter))).returning(fields).get();
      if (!user || !saved) throw refused();
      return { user, session: createSession(tx, user.id, c.req.header("user-agent")) };
    }, { behavior: "immediate" });
    setSessionCookie(c, session);
    return c.json({ token: session.token, user });
  });

operation(passkeysRouter, "GET", "/", "list_passkeys", "List your passkeys.", null, c =>
  c.json({ passkeys: c.get("db").select(fields).from(passkeys).where(eq(passkeys.userId, signedIn(c).user.id)).all() }));

operation(passkeysRouter, "PATCH", "/:id", "rename_passkey", "Rename your passkey.", z.strictObject({ name: nameField }), (c, patch) => {
  const row = c.get("db").update(passkeys).set(patch).where(and(
    eq(passkeys.userId, signedIn(c).user.id), eq(passkeys.id, c.req.param("id")),
  )).returning(fields).get();
  if (!row) throw missing();
  return c.json(row);
});

operation(passkeysRouter, "DELETE", "/:id", "delete_passkey", "Delete your passkey.", null, c => {
  const userId = signedIn(c).user.id;
  c.get("db").transaction(tx => {
    const mine = eq(passkeys.userId, userId);
    if (!tx.delete(passkeys).where(and(mine, eq(passkeys.id, c.req.param("id")))).returning(fields).get()) throw missing();
    if (!tx.select({ id: passkeys.id }).from(passkeys).where(mine).get() &&
        !tx.select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId)).get()?.hash) {
      throw new DomainError("Set a password before removing your last passkey.", 409, "last_factor");
    }
  }, { behavior: "immediate" });
  return c.json({ deleted: true });
});
