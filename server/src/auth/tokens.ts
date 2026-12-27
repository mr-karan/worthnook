import { createHash, randomBytes } from "node:crypto";
import { eq, getTableColumns } from "drizzle-orm";
import { apiTokens } from "../db/schema.ts";
import { newId, type DbOrTx } from "../repos/command.ts";
import { nowMs } from "../time.ts";

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

const { tokenHash: _privateHash, ...tokenFields } = getTableColumns(apiTokens);

export { tokenFields };

export function issueToken(db: DbOrTx, input: { name: string; scope: "full" | "read-only"; expiresAt?: number | null }) {
  const marker = input.scope === "full" ? "wnk_" : "wnk_ro_";
  const token = marker + randomBytes(32).toString("base64url");
  const metadata = db.insert(apiTokens).values({
    ...input, id: newId(), prefix: token.slice(0, marker.length + 6), tokenHash: hashToken(token), createdAt: nowMs(),
  }).returning(tokenFields).get();
  return { token, metadata };
}

export function resolveToken(db: DbOrTx, token: string) {
  const row = db.select(tokenFields).from(apiTokens).where(eq(apiTokens.tokenHash, hashToken(token))).get();
  const now = nowMs();
  // After going back a version, the table can hold an access level this one does not know.
  if (!row || !apiTokens.scope.enumValues.includes(row.scope) || (row.expiresAt !== null && row.expiresAt <= now)) return null;
  if (!row.paused && (!row.lastUsedAt || now - row.lastUsedAt >= 60_000)) {
    db.update(apiTokens).set({ lastUsedAt: now }).where(eq(apiTokens.id, row.id)).run();
  }
  return row;
}
