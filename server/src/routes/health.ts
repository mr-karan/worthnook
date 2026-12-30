import { sql } from "drizzle-orm";
import { Hono } from "hono";

import type { AppEnv } from "../app.ts";
import { operation } from "./operation.ts";

export const healthRouter = new Hono<AppEnv>();

operation(healthRouter, "GET", "/", "health",
  "Check database availability and server version. `backups` appears, as `failed`, while scheduled backups fail.", null, (c) => {
  const config = c.get("config");
  let dbOk = false;
  try {
    c.get("db").run(sql`SELECT 1`);
    dbOk = true;
  } catch {
    dbOk = false;
  }
  // The server still works without backups, so its status stays ok. A monitor can watch this field.
  const backups = c.get("backupStatus").failure && { backups: "failed" };
  return c.json({ status: dbOk ? "ok" : "degraded", version: config.version, revision: config.revision, db: dbOk, ...backups });
});
