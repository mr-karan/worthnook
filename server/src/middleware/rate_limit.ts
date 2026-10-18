import { getConnInfo } from "hono/bun";
import type { Context, MiddlewareHandler } from "hono";

import { INTERNAL_CALLER_ADDRESS } from "../request_env.ts";
import type { AppEnv } from "../app.ts";
import { jsonError } from "../errors.ts";

/// In-process fixed-window rate limiter: a backstop against LLM cost explosion (runaway client,
/// leaked key), not multi-tenant fairness.
///
/// Keyed by the TCP remote address, NOT X-Forwarded-For: XFF is client-forgeable, so keying on it
/// lets an attacker mint a fresh bucket per request. Only behind a trusted proxy
/// (config.trustProxy) is the client IP read from XFF, since otherwise everyone shares the
/// proxy's bucket. Without a peer address, one global bucket applies.
///
/// The window bounds arrival rate, not requests in flight: slow model calls can pile up on the
/// provider's meter while the counter looks calm. `maxConcurrent` caps in-flight requests for the
/// whole bucket, since the protected thing is this server's outbound spend.

/** The caller's address for rate-limit keying, or undefined when unknown. */
export function clientAddress(c: Context<AppEnv>, trustProxy: boolean): string | undefined {
  const internalCaller = c.env?.[INTERNAL_CALLER_ADDRESS];
  if (internalCaller !== undefined) return internalCaller.address;
  const remoteAddress = () => {
    try {
      return getConnInfo(c).remote.address;
    } catch {
      // Hono app.request() tests have no Bun server in the env.
      return undefined;
    }
  };
  if (trustProxy) {
    return c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
      c.req.header("x-real-ip") ||
      remoteAddress();
  }
  return remoteAddress();
}

interface Window {
  count: number;
  resetAt: number;
}

export function rateLimit(opts: {
  /** Max requests allowed per window. <= 0 disables the window. */
  max: number;
  windowMs: number;
  bucket: string;
  /** Honor X-Forwarded-For (only safe behind a trusted reverse proxy). */
  trustProxy: boolean;
  /** Max requests in flight through this bucket at once. Unset or <= 0
   *  disables the concurrency gate. */
  maxConcurrent?: number;
}): MiddlewareHandler<AppEnv> {
  const windows = new Map<string, Window>();
  const maxConcurrent = opts.maxConcurrent ?? 0;
  let inFlight = 0;

  return async (c, next) => {
    if (opts.max > 0 && !withinWindow(c)) {
      return jsonError(c, 429, "rate_limited", "Too many requests");
    }
    if (maxConcurrent > 0) {
      if (inFlight >= maxConcurrent) {
        // Only running requests to wait for, so the retry hint is the shortest the header can express.
        c.header("retry-after", "1");
        return jsonError(c, 429, "rate_limited", "Too many concurrent requests");
      }
      inFlight += 1;
      try {
        await next();
      } finally {
        inFlight -= 1;
      }
      return;
    }
    return next();
  };

  /** Counts this request against its caller's window. False once the window
   *  is spent, having set `retry-after` on the response. */
  function withinWindow(c: Context<AppEnv>): boolean {
    const key = `${opts.bucket}:${clientAddress(c, opts.trustProxy) ?? "global"}`;
    const now = Date.now();

    let w = windows.get(key);
    if (!w || now >= w.resetAt) {
      w = { count: 0, resetAt: now + opts.windowMs };
      windows.set(key, w);
    }
    w.count += 1;

    if (w.count > opts.max) {
      const retryAfterS = Math.max(1, Math.ceil((w.resetAt - now) / 1000));
      c.header("retry-after", String(retryAfterS));
      return false;
    }

    // Sweep expired windows when a new one is created so the Map tracks only active peers.
    if (w.count === 1) {
      for (const [k, v] of windows) {
        if (now >= v.resetAt) windows.delete(k);
      }
    }

    return true;
  }
}
