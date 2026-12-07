import { sql } from "drizzle-orm";
import { Hono } from "hono";

import type { AppEnv } from "../app.ts";

export const healthRouter = new Hono<AppEnv>();

healthRouter.get("/", (c) => {
  const config = c.get("config");
  let dbOk = false;
  try {
    c.get("db").run(sql`SELECT 1`);
    dbOk = true;
  } catch {
    dbOk = false;
  }
  return c.json({ status: dbOk ? "ok" : "degraded", version: config.version, revision: config.revision, db: dbOk });
});
