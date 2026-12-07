import { eq } from "drizzle-orm";
import { z } from "zod";

import type { DbOrTx } from "../repos/command.ts";
import { OWNER_ID, owner } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { NAME_MAX_CHARS } from "../limits.ts";
import { nowMs } from "../time.ts";

export const PASSWORD_MIN_CHARS = 8;
// argon2 hashes any length, but an unbounded body is a cheap way to burn CPU.
export const PASSWORD_MAX_CHARS = 256;

export const usernameField = z.string().trim().toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{1,31}$/, "2-32 letters, digits, dots, dashes or underscores, starting with a letter or digit");
export const passwordField = z.string().min(PASSWORD_MIN_CHARS).max(PASSWORD_MAX_CHARS);
export const displayNameField = z.string().trim().min(1).max(NAME_MAX_CHARS);

export interface OwnerView {
  id: string;
  username: string;
  name: string;
}

export function readOwner(db: DbOrTx): OwnerView | null {
  return db.select({ id: owner.id, username: owner.username, name: owner.name }).from(owner).get() ?? null;
}

export function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "argon2id" });
}

/** Hashed before the insert so the write itself is one statement: the fixed id makes a second claim a conflict, not a race. */
export async function claimOwner(
  db: DbOrTx,
  input: { username: string; name: string; password: string },
): Promise<OwnerView> {
  const passwordHash = await hashPassword(input.password);
  const at = nowMs();
  const inserted = db.insert(owner)
    .values({ id: OWNER_ID, username: input.username, name: input.name, passwordHash, createdAt: at, updatedAt: at })
    .onConflictDoNothing()
    .returning({ id: owner.id, username: owner.username, name: owner.name })
    .get();
  if (!inserted) throw new DomainError("This server already has an owner.", 409, "already_setup");
  return inserted;
}

// Verified even when the username is wrong, so timing does not reveal which half failed.
let dummyHash: Promise<string> | undefined;

export async function verifyLogin(db: DbOrTx, username: string, password: string): Promise<OwnerView | null> {
  const row = db.select().from(owner).where(eq(owner.username, username.trim().toLowerCase())).get();
  const ok = await Bun.password.verify(password, row?.passwordHash ?? await (dummyHash ??= hashPassword("timing-equalizer")));
  return ok && row ? { id: row.id, username: row.username, name: row.name } : null;
}

export async function verifyOwnerPassword(db: DbOrTx, password: string): Promise<boolean> {
  const row = db.select({ passwordHash: owner.passwordHash }).from(owner).get();
  return row ? Bun.password.verify(password, row.passwordHash) : false;
}

export async function setOwnerPassword(db: DbOrTx, password: string): Promise<void> {
  const passwordHash = await hashPassword(password);
  const updated = db.update(owner).set({ passwordHash, updatedAt: nowMs() }).returning({ id: owner.id }).get();
  if (!updated) throw new DomainError("This server has no owner yet.", 404, "setup_required");
}
