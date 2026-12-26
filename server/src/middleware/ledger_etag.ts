import { randomBytes } from "node:crypto";

import { sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";

import type { AppEnv } from "../app.ts";
import { householdToday } from "../ledger/settings.ts";

/**
 * Answers a read with 304 while nothing it depends on has changed: the ledger, the household's date, the user and the URL.
 * SQLite counts the writes, so no writer can forget to: total_changes() on this connection, data_version for any other.
 * Mount it after sign-in is checked, and only on reads that depend on nothing else.
 */
export function ledgerEtag(): MiddlewareHandler<AppEnv> {
  // SQLite starts counting again with each process.
  const boot = randomBytes(16).toString("base64url");
  return async (c, next) => {
    if (c.req.method !== "GET") return next();
    const db = c.get("db");
    // Read before the answer is computed, so a write in between can only make the answer newer than its tag.
    const revision = db.all(sql`SELECT total_changes(), data_version FROM pragma_data_version`);
    const etag = `W/"${Bun.SHA256.hash(JSON.stringify([boot, revision, householdToday(db), c.get("session")?.user, c.req.url]), "base64url")}"`;
    const headers = { etag, "cache-control": "private, no-cache" };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    await next();
    if (c.res.status === 200) for (const [name, value] of Object.entries(headers)) c.header(name, value);
  };
}
