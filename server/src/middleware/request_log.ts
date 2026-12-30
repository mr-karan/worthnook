import type { MiddlewareHandler } from "hono";

import type { AppEnv } from "../app.ts";
import { log } from "../log.ts";

/** One line per request; health is pinged every few seconds, so it logs at debug. */
export function requestLog(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const start = Date.now();
    await next();
    // Hono's route template is a bare "/*" for 404 and SPA fallback, so use the literal path there.
    const route = c.req.routePath === "/*" ? c.req.path : c.req.routePath;
    // Invite links made before 0.17.0 carry the token in the path.
    const path = route.replace(/(\/app\/invite)\/[^/]+/, "$1/:token");
    const fields = {
      method: c.req.method,
      path,
      status: c.res.status,
      durationMs: Date.now() - start,
      requestId: c.get("requestId"),
    };
    if (path === "/api/v1/health") {
      log.debug("http_request", fields);
      return;
    }
    log.info("http_request", fields);
  };
}
