import { Hono } from "hono";
import { sql } from "drizzle-orm";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { registerContracts } from "./_fields.ts";

const healthResponse = z.object({
  status: z.enum(["ok", "degraded"]), version: z.string(), revision: z.string(), db: z.boolean(),
});

export const healthRouter = new Hono<AppEnv>();

healthRouter.get("/", (c) => {
  const db = c.get("db");
  const config = c.get("config");
  let dbOk = false;
  try {
    db.run(sql`SELECT 1`);
    dbOk = true;
  } catch {
    dbOk = false;
  }
  return c.json({
    status: dbOk ? "ok" : "degraded",
    version: config.version,
    // Read with `version`: same version, different revision is a different binary, so an adapter can tell a stale server.
    revision: config.revision,
    db: dbOk,
  } satisfies z.input<typeof healthResponse>);
});

registerContracts("/api/v1/health", {
  "GET /": { summary: "Check server health", description: "Reports whether the server can query its database, plus the running version and build revision.", responses: { 200: healthResponse } },
});
