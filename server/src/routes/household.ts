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
import { newId } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { nameField } from "./_fields.ts";
import { operation } from "./operation.ts";

export const householdRouter = new Hono<AppEnv>();
const inviteFields = { role: invites.role, label: invites.label, expiresAt: invites.expiresAt };
const pending = () => and(isNull(invites.usedAt), gt(invites.expiresAt, nowMs()));
const available = (token: string) => and(pending(), eq(invites.tokenHash, hashToken(token)));
const invalid = () => new DomainError("This invitation has expired or is no longer available.", 404, "invalid_invite");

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
    const token = randomBytes(32).toString("base64url");
    const url = new URL("/app/invite/" + token, publicOrigin(c)).href;
    const invite = c.get("db").insert(invites).values({
      id: newId(), createdByUserId: signedIn(c).user.id, tokenHash: hashToken(token),
      label: input.label, role: input.role, expiresAt: nowMs() + input.expiresInDays * 86_400_000,
    }).returning({ id: invites.id, ...inviteFields }).get();
    return c.json({ ...invite, url }, 201);
  });

operation(householdRouter, "DELETE", "/invites/:id", "revoke_invite", "Revoke an unused invitation.", null, c => {
  const row = c.get("db").delete(invites).where(and(eq(invites.id, c.req.param("id")), pending())).returning().get();
  if (!row) throw invalid();
  return c.json({ deleted: true });
});

operation(householdRouter, "GET", "/invites/:token", "check_invite", "Check a household invitation.", null, c => {
  const invite = c.get("db").select(inviteFields).from(invites).where(available(c.req.param("token"))).get();
  return c.json(invite ? { valid: true, ...invite } : { valid: false });
});

operation(householdRouter, "POST", "/invites/:token/accept", "accept_invite", "Join the shared ledger.", signup, async (c, input) => {
  const db = c.get("db");
  const token = c.req.param("token");
  if (!db.select({ id: invites.id }).from(invites).where(available(token)).get()) throw invalid();
  const hash = await hashPassword(input.password);
  const { user, session, codes } = db.transaction(tx => {
    const invite = tx.update(invites).set({ usedAt: nowMs() }).where(available(token)).returning().get();
    if (!invite) throw invalid();
    const user = createUser(tx, input, hash, invite.role);
    tx.update(invites).set({ usedByUserId: user.id }).where(eq(invites.id, invite.id)).run();
    return { user, session: createSession(tx, user.id, c.req.header("user-agent")), codes: replaceCodes(tx, user.id) };
  }, { behavior: "immediate" });
  setSessionCookie(c, session);
  return c.json({ user, token: session.token, recoveryCodes: codes }, 201);
});

operation(householdRouter, "DELETE", "/members/:id", "remove_member", "Remove a login and its credentials.", null, c => {
  c.get("db").transaction(tx => {
    assertLive(tx, signedIn(c));
    const deleted = tx.delete(users).where(eq(users.id, c.req.param("id"))).returning({ id: users.id }).get();
    if (!deleted) throw new DomainError("User not found.", 404, "user_not_found");
    if (!tx.select({ id: users.id }).from(users).where(and(eq(users.role, "owner"), eq(users.disabled, false))).get()) {
      throw new DomainError("The household needs an owner.", 409, "last_owner");
    }
  }, { behavior: "immediate" });
  return c.json({ deleted: true });
});
