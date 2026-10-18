import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import type { Db } from "../db/index.ts";
import { authApiKeys } from "../db/schema.ts";
import { SCOPES, type Scope } from "./scopes.ts";
import type { WebAuth } from "./sessions.ts";

// Keys are better-auth API Key plugin keys; this module only maps our scopes onto its permission statements.

const SCOPE_RESOURCE = "worthnook";

// Keys made before scopes were read and write only reached changes, so they read as `write`.
const RETIRED_WRITE_SCOPES = ["capture", "judge", "admin"] as const;

const permissionsField = z.object({
  [SCOPE_RESOURCE]: z.array(z.enum([...SCOPES, ...RETIRED_WRITE_SCOPES])).min(1),
});

export interface KeySummary {
  id: string;
  name: string;
  scopes: Scope[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revoked: boolean;
}

export interface VerifiedKey {
  userId: string;
  scopes: ReadonlySet<Scope>;
}

function scopesOf(permissions: unknown): Scope[] {
  // Every key is created through createKey, so a failure here is a corrupted row, not client input.
  const stored = new Set(permissionsField.parse(permissions)[SCOPE_RESOURCE]);
  const writes = stored.has("write") || RETIRED_WRITE_SCOPES.some((scope) => stored.has(scope));
  return SCOPES.filter((scope) => (scope === "write" ? writes : stored.has(scope)));
}

/** The returned secret is shown once: the plugin stores only its hash. */
export async function createKey(
  auth: WebAuth,
  userId: string,
  input: { name: string; scopes: Scope[]; expiresInDays?: number | undefined },
): Promise<{ key: KeySummary; secret: string }> {
  const created = await auth.api.createApiKey({
    body: {
      userId,
      name: input.name,
      permissions: { [SCOPE_RESOURCE]: input.scopes },
      expiresIn: input.expiresInDays === undefined ? null : input.expiresInDays * 24 * 60 * 60,
    },
  });
  return {
    key: {
      id: created.id,
      name: input.name,
      scopes: input.scopes,
      createdAt: created.createdAt.getTime(),
      lastUsedAt: null,
      expiresAt: created.expiresAt?.getTime() ?? null,
      revoked: false,
    },
    secret: created.key,
  };
}

/** Newest first, revoked included; the plugin drops a key once it expires. */
export function listKeys(db: Db, userId: string): KeySummary[] {
  return db.select().from(authApiKeys)
    .where(eq(authApiKeys.referenceId, userId))
    .orderBy(desc(authApiKeys.createdAt))
    .all()
    .map((row) => ({
      id: row.id,
      name: row.name ?? "",
      scopes: scopesOf(row.permissions === null ? null : JSON.parse(row.permissions)),
      createdAt: row.createdAt.getTime(),
      lastUsedAt: row.lastRequest?.getTime() ?? null,
      expiresAt: row.expiresAt?.getTime() ?? null,
      revoked: row.enabled === false,
    }));
}

export function keyCount(db: Db, userId: string): number {
  return db.select({ id: authApiKeys.id }).from(authApiKeys).where(eq(authApiKeys.referenceId, userId)).all().length;
}

export function keyOwner(db: Db, keyId: string): string | undefined {
  return db.select({ userId: authApiKeys.referenceId }).from(authApiKeys).where(eq(authApiKeys.id, keyId)).get()?.userId;
}

export async function revokeKey(auth: WebAuth, db: Db, userId: string, keyId: string): Promise<KeySummary | undefined> {
  if (!listKeys(db, userId).some((key) => key.id === keyId)) return undefined;
  await auth.api.updateApiKey({ body: { keyId, userId, enabled: false } });
  return listKeys(db, userId).find((key) => key.id === keyId);
}

export async function verifyKey(auth: WebAuth, secret: string): Promise<VerifiedKey | undefined> {
  const result = await auth.api.verifyApiKey({ body: { key: secret } });
  if (!result.valid || result.key === null) return undefined;
  return { userId: result.key.referenceId, scopes: new Set(scopesOf(result.key.permissions)) };
}
