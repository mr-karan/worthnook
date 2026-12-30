import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { newId, type DbOrTx } from "../repos/command.ts";
import { recoveryCodes, users } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { NAME_MAX_CHARS } from "../limits.ts";
import { hashToken } from "./tokens.ts";

export const PASSWORD_MIN_CHARS = 8;
export const PASSWORD_MAX_CHARS = 256;
export const usernameField = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,31}$/, "2-32 letters, digits, dots, dashes or underscores, starting with a letter or digit");
export const passwordField = z.string().min(PASSWORD_MIN_CHARS).max(PASSWORD_MAX_CHARS);
export const displayNameField = z.string().trim().min(1).max(NAME_MAX_CHARS);
export const signup = z.strictObject({ username: usernameField, name: displayNameField.optional(), password: passwordField });
export const currentPassword = z.string().min(1).max(PASSWORD_MAX_CHARS).optional();

export const userFields = { id: users.id, username: users.username, name: users.name, role: users.role };
export type User = Pick<typeof users.$inferSelect, keyof typeof userFields>;

export function readOwner(db: DbOrTx) {
  return db.select(userFields).from(users).where(and(eq(users.role, "owner"), eq(users.disabled, false)))
    .orderBy(users.createdAt).get() ?? null;
}

export function hashPassword(password: string) {
  return Bun.password.hash(password, { algorithm: "argon2id" });
}

export function createUser(db: DbOrTx, input: z.output<typeof signup>, passwordHash: string, role: User["role"]) {
  const user = db.insert(users).values({
    id: newId(), username: input.username, name: input.name ?? input.username, passwordHash, role,
  }).onConflictDoNothing().returning(userFields).get();
  if (!user) throw new DomainError("That username is taken. Choose another.", 409, "username_taken");
  return user;
}

export function replaceCodes(db: DbOrTx, userId: string) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const codes = Array.from({ length: 8 }, () =>
    Array.from(randomBytes(16), b => alphabet[b & 31]).join("").match(/.{4}/g)!.join("-"));
  db.delete(recoveryCodes).where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt))).run();
  db.insert(recoveryCodes).values(codes.map(code => ({ id: newId(), userId, codeHash: hashToken(code) }))).run();
  return codes;
}

// Keep unsuccessful password checks comparable for unknown and passkey-only users.
let dummyHash: Promise<string> | undefined;
export async function verifyLogin(db: DbOrTx, username: string, password: string) {
  const row = db.select().from(users).where(eq(users.username, username)).get();
  const ok = await Bun.password.verify(password, row?.passwordHash ?? await (dummyHash ??= hashPassword("timing-equalizer")));
  return ok && row?.passwordHash && !row.disabled ? row : null;
}
