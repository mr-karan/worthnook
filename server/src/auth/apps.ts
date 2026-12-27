import { randomBytes } from "node:crypto";

import { eq, getTableColumns } from "drizzle-orm";
import { z } from "zod";

import { apps } from "../db/schema.ts";
import { type DbOrTx, newId } from "../repos/command.ts";
import { nowMs } from "../time.ts";
import { hashToken } from "./tokens.ts";

const level = z.enum(["read", "change"]);
const readOnly = z.enum(["read"]);

/** What an owner can allow an app, by area. An area that is left out is closed to it. Change includes read. */
export const appAccess = z.strictObject({
  transactions: level.optional(),
  accounts: level.optional(),
  plan: level.optional().describe("Categories, targets and the money assigned to them"),
  bills: level.optional(),
  payees: readOnly.optional(),
  reports: readOnly.optional(),
}).refine(access => Object.values(access).some(Boolean), "Choose at least one area.");
export type AppAccess = z.output<typeof appAccess>;

// It starts with wnk_, which every older version refuses when it finds no such token, even with sign-in off.
const PREFIX = "wnk_app_";
const SHAPE = /^wnk_app_[\w-]{43}$/;
export const isAppToken = (token: string) => SHAPE.test(token);

const { tokenHash: _, ...appFields } = getTableColumns(apps);
export { appFields };
export type App = Omit<typeof apps.$inferSelect, "tokenHash">;

export function addApp(db: DbOrTx, input: Pick<App, "name" | "access"> & { expiresAt?: number | null }) {
  const token = PREFIX + randomBytes(32).toString("base64url");
  const app = db.insert(apps).values({
    ...input, id: newId(), prefix: token.slice(0, PREFIX.length + 6), tokenHash: hashToken(token), createdAt: nowMs(),
  }).returning(appFields).get();
  return { token, app };
}

/** The app that holds this token, or null if there is none or it has expired. */
export function resolveApp(db: DbOrTx, token: string): App | null {
  const at = nowMs();
  const app = db.select(appFields).from(apps).where(eq(apps.tokenHash, hashToken(token))).get();
  if (!app || (app.expiresAt !== null && app.expiresAt <= at)) return null;
  if (!app.paused && (!app.lastUsedAt || at - app.lastUsedAt >= 60_000)) {
    db.update(apps).set({ lastUsedAt: at }).where(eq(apps.id, app.id)).run();
  }
  return app;
}

/** Whether a request that stays open may go on. It ends when the app is removed, paused, expired or given other access. */
export function sameAccess(db: DbOrTx, { id, access }: App) {
  const app = db.select(appFields).from(apps).where(eq(apps.id, id)).get();
  return !!app && !app.paused && (app.expiresAt === null || app.expiresAt > nowMs()) &&
    JSON.stringify(app.access) === JSON.stringify(access);
}
