import { and, eq, isNotNull } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { authAccounts, authUsers } from "../db/schema.ts";

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

export const CREDENTIAL_PROVIDER = "credential";

// argon2id at OWASP's minimum; the parameters live in each PHC string, so raising them keeps old hashes valid.
const ARGON2ID = { algorithm: "argon2id", memoryCost: 19_456, timeCost: 2 } as const;

export function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, ARGON2ID);
}

export function verifyPassword({ hash, password }: { hash: string; password: string }): Promise<boolean> {
  return Bun.password.verify(password, hash);
}

export function passwordProblem(password: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  return undefined;
}

function passwordHashes(db: Db) {
  return db.select({ id: authUsers.id, username: authUsers.username, hash: authAccounts.password })
    .from(authUsers)
    .innerJoin(authAccounts, and(
      eq(authAccounts.userId, authUsers.id),
      eq(authAccounts.providerId, CREDENTIAL_PROVIDER),
      isNotNull(authAccounts.password),
    ));
}

export function anyUserCanLogIn(db: Db): boolean {
  return passwordHashes(db).get() !== undefined;
}

export function loginPasswordHash(db: Db, username: string): string | undefined {
  return passwordHashes(db).where(eq(authUsers.username, username)).get()?.hash ?? undefined;
}

export function currentPasswordHash(db: Db, userId: string): string | undefined {
  return passwordHashes(db).where(eq(authUsers.id, userId)).get()?.hash ?? undefined;
}
