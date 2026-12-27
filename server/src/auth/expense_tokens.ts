import { randomBytes } from "node:crypto";

import { and, eq, getTableColumns, gt, isNull, or } from "drizzle-orm";

import { expenseTokens, users } from "../db/schema.ts";
import { type DbOrTx, newId } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { hashToken } from "./tokens.ts";

export const EXPENSE_ENDPOINT = "/api/v1/mcp/add";
// It starts with wnk_, which every older version refuses when it finds no such token, even with sign-in off.
const PREFIX = "wnk_add_";
const SHAPE = /^wnk_add_[\w-]{43}$/;

/** Everything an expense token may call. A route that is not listed is refused, so a new one stays closed to it. */
const ALLOWED: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ["GET", /^\/api\/v1\/expenses\/choices$/],
  ["POST", /^\/api\/v1\/expenses$/],
  ["DELETE", /^\/api\/v1\/expenses\/[\w-]+$/],
  ...["POST", "GET", "DELETE"].map(method => [method, /^\/api\/v1\/mcp\/add$/] as const),
];

export const isExpenseToken = (token: string) => SHAPE.test(token);
export const expenseTokenMay = (method: string, path: string) => ALLOWED.some(([m, p]) => m === method && p.test(path));

const { tokenHash: _, ...expenseTokenFields } = getTableColumns(expenseTokens);
export { expenseTokenFields };
export type ExpenseToken = Omit<typeof expenseTokens.$inferSelect, "tokenHash">;

export function issueExpenseToken(db: DbOrTx, input: Pick<ExpenseToken, "name" | "userId" | "accountIds" | "maxAmountCents"> & { expiresAt?: number | null }) {
  const token = PREFIX + randomBytes(32).toString("base64url");
  const metadata = db.insert(expenseTokens).values({
    ...input, id: newId(), prefix: token.slice(0, PREFIX.length + 6), tokenHash: hashToken(token), createdAt: nowMs(),
  }).returning(expenseTokenFields).get();
  return { token, metadata };
}

/** The live token, or null if it is unknown or expired, or its person can no longer sign in. */
export function resolveExpenseToken(db: DbOrTx, token: string): ExpenseToken | null {
  const at = nowMs();
  const row = db.select(expenseTokenFields).from(expenseTokens).innerJoin(users, eq(users.id, expenseTokens.userId))
    .where(and(eq(expenseTokens.tokenHash, hashToken(token)), eq(users.disabled, false), or(isNull(expenseTokens.expiresAt), gt(expenseTokens.expiresAt, at)))).get();
  if (!row) return null;
  if (!row.paused && (!row.lastUsedAt || at - row.lastUsedAt >= 60_000)) {
    db.update(expenseTokens).set({ lastUsedAt: at }).where(eq(expenseTokens.id, row.id)).run();
  }
  return row;
}
