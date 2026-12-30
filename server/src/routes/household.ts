import { randomBytes } from "node:crypto";
import { and, count, eq, gt, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../app.ts";
import { publicOrigin } from "../auth/origin.ts";
import { createUser, hashPassword, replaceCodes, signup, userFields } from "../auth/owner.ts";
import { assertLive, createSession, hashToken, setSessionCookie, signedIn } from "../auth/sessions.ts";
import { invites, passkeys, users } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { type DbOrTx, newId, notifyObservers } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { nameField } from "./_fields.ts";
import { operation } from "./operation.ts";

export const householdRouter = new Hono<AppEnv>();
const inviteFields = { role: invites.role, label: invites.label, expiresAt: invites.expiresAt };
/** A revoked invitation keeps its row, so that its link can say what happened. */
const REVOKED = 0;
const pending = () => and(isNull(invites.usedAt), gt(invites.expiresAt, nowMs()));
const available = (token: string) => and(pending(), eq(invites.tokenHash, hashToken(token)));
const INVALID = {
  used: "This invite link was already used. If you used it, log in.",
  revoked: "This invite link was cancelled. Ask for a new one.",
  expired: "This invite link has expired. Ask for a new one.",
  unknown: "This invite link doesn't work. Check that you copied all of it, or ask for a new one.",
};

/** Why a link no longer works. Only somebody who holds it can ask. */
function refusal(db: DbOrTx, token: string) {
  const invite = db.select().from(invites).where(eq(invites.tokenHash, hashToken(token))).get();
  const reason = !invite ? "unknown" : invite.usedAt !== null ? "used" : invite.expiresAt === REVOKED ? "revoked" : "expired";
  return { reason, message: INVALID[reason] } as const;
}
const invalid = (db: DbOrTx, token: string) => new DomainError(refusal(db, token).message, 404, "invalid_invite");

operation(householdRouter, "GET", "/members", "list_members", "List the household and your pending invitations.", null, c => {
  const db = c.get("db");
  const members = db.select({ ...userFields, createdAt: users.createdAt, passkeyCount: count(passkeys.id),
    hasPassword: sql`${users.passwordHash} is not null`.mapWith(Boolean),
  }).from(users).leftJoin(passkeys, eq(passkeys.userId, users.id)).groupBy(users.id).orderBy(users.createdAt).all();
  if (signedIn(c).user.role !== "owner") return c.json({ members });
  return c.json({ members, invites: db.select({ id: invites.id, ...inviteFields }).from(invites).where(pending()).all() });
});

operation(householdRouter, "POST", "/invites", "create_invite", "Create a single-use household invitation.",
  z.strictObject({
    label: nameField.nullish(), role: z.enum(["member", "owner"]).default("member"), expiresInDays: z.int().min(1).max(30).default(7),
  }), (c, input) => {
    // After the #, so that it stays out of the logs of this server and any proxy.
    const token = randomBytes(32).toString("base64url");
    const url = new URL("/app/invite#" + token, publicOrigin(c)).href;
    const invite = c.get("db").insert(invites).values({
      id: newId(), createdByUserId: signedIn(c).user.id, tokenHash: hashToken(token),
      label: input.label, role: input.role, expiresAt: nowMs() + input.expiresInDays * 86_400_000,
    }).returning({ id: invites.id, ...inviteFields }).get();
    return c.json({ ...invite, url }, 201);
  });

operation(householdRouter, "DELETE", "/invites/:id", "revoke_invite", "Revoke an unused invitation.", null, c => {
  const db = c.get("db");
  const row = db.update(invites).set({ expiresAt: REVOKED }).where(and(eq(invites.id, c.req.param("id")), pending())).returning().get();
  if (!row) throw new DomainError("This invitation was already used, or has expired.", 404, "invalid_invite");
  notifyObservers(db);
  return c.json({ deleted: true });
});

const inviteToken = z.string().min(1).max(200);

operation(householdRouter, "POST", "/invites/check", "check_invite", "Check a household invitation.", z.strictObject({ token: inviteToken }), (c, { token }) => {
  const db = c.get("db");
  // Without the label, which the owner wrote for themselves.
  const invite = db.select({ role: invites.role, expiresAt: invites.expiresAt, invitedBy: users.name }).from(invites)
    .innerJoin(users, eq(users.id, invites.createdByUserId)).where(available(token)).get();
  return c.json(invite ? { valid: true, ...invite } : { valid: false, ...refusal(db, token) });
});

operation(householdRouter, "POST", "/invites/accept", "accept_invite", "Join the shared ledger.", signup.extend({ token: inviteToken }), async (c, { token, ...input }) => {
  const db = c.get("db");
  if (!db.select({ id: invites.id }).from(invites).where(available(token)).get()) throw invalid(db, token);
  const hash = await hashPassword(input.password);
  const { user, session, codes } = db.transaction(tx => {
    const invite = tx.update(invites).set({ usedAt: nowMs() }).where(available(token)).returning().get();
    if (!invite) throw invalid(tx, token);
    const user = createUser(tx, input, hash, invite.role);
    tx.update(invites).set({ usedByUserId: user.id }).where(eq(invites.id, invite.id)).run();
    return { user, session: createSession(tx, user.id, c.req.header("user-agent")), codes: replaceCodes(tx, user.id) };
  }, { behavior: "immediate" });
  notifyObservers(db);
  setSessionCookie(c, session);
  return c.json({ user, token: session.token, recoveryCodes: codes }, 201);
});

operation(householdRouter, "DELETE", "/members/:id", "remove_member", "Remove a login and its credentials.", null, c => {
  const db = c.get("db");
  db.transaction(tx => {
    assertLive(tx, signedIn(c));
    const deleted = tx.delete(users).where(eq(users.id, c.req.param("id"))).returning({ id: users.id }).get();
    if (!deleted) throw new DomainError("User not found.", 404, "user_not_found");
    if (!tx.select({ id: users.id }).from(users).where(and(eq(users.role, "owner"), eq(users.disabled, false))).get()) {
      throw new DomainError("The household needs an owner.", 409, "last_owner");
    }
  }, { behavior: "immediate" });
  // Ends the event stream of the person removed, so their open page closes.
  notifyObservers(db);
  return c.json({ deleted: true });
});
