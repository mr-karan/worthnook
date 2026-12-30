import { randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { publicOrigin } from "../auth/origin.ts";
import { currentPassword, hashPassword, passwordField, replaceCodes, userFields } from "../auth/owner.ts";
import { assertLive, hashToken, reauthenticate, revokeSessions } from "../auth/sessions.ts";
import { passkeys, passwordResets, users } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { type DbOrTx, newId, notifyObservers } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { operation } from "./operation.ts";

export const passwordResetsRouter = new Hono<AppEnv>();
const TTL_MS = 60 * 60_000;
/** A link that a newer one replaced keeps its row, so that it can say what happened. */
const CANCELLED = 0;
const INVALID = {
  used: "This reset link was already used. Log in with your new password, or ask for a new link.",
  cancelled: "This reset link was cancelled. Ask for a new one.",
  expired: "This reset link has expired. Ask for a new one.",
  unknown: "This reset link doesn't work. Check that you copied all of it, or ask for a new one.",
};

// An owner has more to protect than a member, so their login never opens through another owner's link.
const resettable = and(eq(users.role, "member"), eq(users.disabled, false));

/** Whose password this link may set, or null if it no longer works. */
function holder(db: DbOrTx, token: string) {
  return db.select({ resetId: passwordResets.id, ...userFields }).from(passwordResets)
    .innerJoin(users, eq(users.id, passwordResets.userId))
    .where(and(eq(passwordResets.tokenHash, hashToken(token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, nowMs()), resettable))
    .get() ?? null;
}

function refusal(db: DbOrTx, token: string) {
  const row = db.select().from(passwordResets).where(eq(passwordResets.tokenHash, hashToken(token))).get();
  const reason = !row ? "unknown" : row.usedAt !== null ? "used" : row.expiresAt > CANCELLED && row.expiresAt <= nowMs() ? "expired" : "cancelled";
  return { reason, message: INVALID[reason] } as const;
}
const invalid = (db: DbOrTx, token: string) => new DomainError(refusal(db, token).message, 404, "invalid_reset");

/** Makes every unused link for this person stop working. */
export function cancelResets(tx: DbOrTx, userId: string) {
  tx.update(passwordResets).set({ expiresAt: CANCELLED }).where(and(eq(passwordResets.userId, userId), isNull(passwordResets.usedAt))).run();
}

operation(passwordResetsRouter, "POST", "/members/:id/password-reset", "create_password_reset",
  "Create a link that lets a member set a new password. It works once, for one hour, and replaces an earlier link.",
  z.strictObject({ currentPassword }), async (c, body) => {
    const session = await reauthenticate(c, body.currentPassword);
    const token = randomBytes(32).toString("base64url");
    const row = c.get("db").transaction(tx => {
      assertLive(tx, session);
      const member = tx.select({ id: users.id, role: users.role }).from(users).where(and(eq(users.id, c.req.param("id")), eq(users.disabled, false))).get();
      if (!member) throw new DomainError("User not found.", 404, "user_not_found");
      if (member.role !== "member") throw new DomainError("A reset link works only for members. An owner can log in with a recovery code.", 409, "owner_reset");
      cancelResets(tx, member.id);
      return tx.insert(passwordResets).values({
        id: newId(), userId: member.id, tokenHash: hashToken(token), createdByUserId: session.user.id, expiresAt: nowMs() + TTL_MS, createdAt: nowMs(),
      }).returning({ userId: passwordResets.userId, expiresAt: passwordResets.expiresAt }).get();
    }, { behavior: "immediate" });
    // Browsers never send the part after #, so the token stays out of the logs of this server and any proxy.
    return c.json({ ...row, url: new URL("/app/reset#" + token, publicOrigin(c)).href }, 201);
  }, { optionalBody: true });

const token = z.string().min(1).max(200);

operation(passwordResetsRouter, "POST", "/password-reset/check", "check_password_reset", "Check a password reset link.",
  z.strictObject({ token }), (c, body) => {
    const db = c.get("db");
    const person = holder(db, body.token);
    return c.json(person ? { valid: true, name: person.name, username: person.username } : { valid: false, ...refusal(db, body.token) });
  });

operation(passwordResetsRouter, "POST", "/password-reset", "reset_password",
  "Set a new password with a reset link. Ends that person's sessions, removes their passkeys and replaces their recovery codes.",
  z.strictObject({ token, newPassword: passwordField }), async (c, body) => {
    const db = c.get("db");
    if (!holder(db, body.token)) throw invalid(db, body.token);
    const passwordHash = await hashPassword(body.newPassword);
    const done = db.transaction(tx => {
      const person = holder(tx, body.token);
      if (!person) throw invalid(tx, body.token);
      tx.update(passwordResets).set({ usedAt: nowMs() }).where(eq(passwordResets.id, person.resetId)).run();
      tx.update(users).set({ passwordHash, updatedAt: nowMs() }).where(eq(users.id, person.id)).run();
      revokeSessions(tx, person.id);
      // Someone else may hold these, and only the person with the link should be able to log in now.
      tx.delete(passkeys).where(eq(passkeys.userId, person.id)).run();
      return { username: person.username, recoveryCodes: replaceCodes(tx, person.id) };
    }, { behavior: "immediate" });
    // Closes the pages of the sessions that ended.
    notifyObservers(db);
    return c.json(done);
  });
