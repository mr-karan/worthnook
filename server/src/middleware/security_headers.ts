import type { MiddlewareHandler } from "hono";

import type { AppEnv } from "../app.ts";

// No script-src: a proxy may add its own script to index.html, and the docs allow it.
const HEADERS = {
  "Content-Security-Policy": "base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

/** Keeps other sites from framing Worthnook, and its addresses from reaching them. A route's own header wins. */
export function securityHeaders(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(HEADERS)) if (!c.res.headers.has(name)) c.header(name, value);
  };
}
