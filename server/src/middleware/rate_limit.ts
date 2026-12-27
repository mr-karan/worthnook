import { getConnInfo } from "hono/bun";
import type { Context, MiddlewareHandler } from "hono";

import type { AppEnv } from "../app.ts";
import { jsonError } from "../errors.ts";

/** The TCP peer, since a client can forge X-Forwarded-For to mint a fresh bucket; XFF only behind a trusted proxy. */
export function clientAddress(c: Context<AppEnv>, trustProxy: boolean): string | undefined {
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

/** A backstop against model spend, not fairness; the window bounds arrival rate, so maxConcurrent bounds slow calls in flight. */
export function rateLimit(opts: {
  /** Max requests allowed per window. <= 0 disables the window. */
  max: number | (() => number);
  windowMs: number;
  bucket: string;
  /** Honor X-Forwarded-For (only safe behind a trusted reverse proxy). */
  trustProxy: boolean;
  /** Max requests in flight through this bucket at once. Unset or <= 0 disables the gate. */
  maxConcurrent?: number | (() => number);
}): MiddlewareHandler<AppEnv> {
  const windows = new Map<string, Window>();
  let inFlight = 0;

  return async (c, next) => {
    const [max, maxConcurrent] = [opts.max, opts.maxConcurrent ?? 0].map(limit => typeof limit === "function" ? limit() : limit) as [number, number];
    if (max > 0 && !withinWindow(c, max)) {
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

  /** False once the window is spent, after setting `retry-after` on the response. */
  function withinWindow(c: Context<AppEnv>, max: number): boolean {
    const key = `${opts.bucket}:${clientAddress(c, opts.trustProxy) ?? "global"}`;
    const now = Date.now();

    let w = windows.get(key);
    if (!w || now >= w.resetAt) {
      w = { count: 0, resetAt: now + opts.windowMs };
      windows.set(key, w);
    }
    w.count += 1;

    if (w.count > max) {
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
