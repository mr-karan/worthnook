import type { Context } from "hono";
import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";

export function publicOrigin(c: Context<AppEnv>): URL {
  const { publicUrl, trustProxy } = c.get("config");
  if (publicUrl) return new URL(publicUrl);
  const url = new URL(c.req.url);
  const host = (trustProxy && c.req.header("x-forwarded-host")) || c.req.header("host") || url.host;
  const forwarded = trustProxy && c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  // A TLS terminator may forward the browser's Origin and Host over plain HTTP.
  // The browser can upgrade the scheme, but cannot choose a different host.
  const https = forwarded === "https" || c.req.header("origin") === "https://" + host.toLowerCase();
  try {
    const base = new URL((https ? "https:" : url.protocol) + "//" + host);
    if (!base.username && !base.password && base.pathname === "/" && !base.search && !base.hash &&
        (base.host === host.toLowerCase() || base.hostname + (base.protocol === "https:" ? ":443" : ":80") === host.toLowerCase())) return base;
  } catch { /* Reject invalid host headers below. */ }
  throw new DomainError("Invalid host.", 400, "invalid_host");
}
