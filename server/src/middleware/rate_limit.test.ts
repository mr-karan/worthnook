import { Hono } from "hono";
import { expect, test } from "vitest";

import type { AppEnv } from "../app.ts";
import { rateLimit } from "./rate_limit.ts";

/** Resolves only when the test says so, so several requests are in flight at once. */
function gate() {
  let release!: () => void;
  const opened = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { opened, release };
}

function appWith(opts: Parameters<typeof rateLimit>[0], handler?: () => Promise<void>) {
  const app = new Hono<AppEnv>();
  app.use("/guarded/*", rateLimit(opts));
  app.get("/guarded/ok", async (c) => {
    if (handler) await handler();
    return c.json({ ok: true });
  });
  return app;
}

test("the fixed window caps requests and names a retry-after", async () => {
  const app = appWith({ max: 2, windowMs: 60_000, bucket: "t1", trustProxy: false });
  expect((await app.request("/guarded/ok")).status).toBe(200);
  expect((await app.request("/guarded/ok")).status).toBe(200);
  const blocked = await app.request("/guarded/ok");
  expect(blocked.status).toBe(429);
  expect(blocked.headers.get("retry-after")).toBe("60");
  expect(await blocked.json()).toEqual({ error: "Too many tries. Try again in 60 seconds.", code: "rate_limited", retryAfterSeconds: 60 });
});

test("max <= 0 disables the window", async () => {
  const app = appWith({ max: 0, windowMs: 60_000, bucket: "t2", trustProxy: false });
  for (let i = 0; i < 5; i++) {
    expect((await app.request("/guarded/ok")).status).toBe(200);
  }
});

test("maxConcurrent bounds in-flight requests independently of the window", async () => {
  const g = gate();
  const app = appWith(
    { max: 0, windowMs: 60_000, bucket: "t3", trustProxy: false, maxConcurrent: 1 },
    () => g.opened,
  );

  const first = app.request("/guarded/ok");
  // Yield so the first request reaches the handler and holds the slot.
  await new Promise((resolve) => setImmediate(resolve));

  const second = await app.request("/guarded/ok");
  expect(second.status).toBe(429);
  expect(second.headers.get("retry-after")).toBe("1");

  g.release();
  expect((await first).status).toBe(200);

  const third = await app.request("/guarded/ok");
  expect(third.status).toBe(200);
});

test("a failing handler still releases its concurrency slot", async () => {
  const app = new Hono<AppEnv>();
  app.use("/guarded/*", rateLimit({ max: 0, windowMs: 60_000, bucket: "t4", trustProxy: false, maxConcurrent: 1 }));
  app.get("/guarded/boom", () => {
    throw new Error("handler exploded");
  });
  app.onError((_e, c) => c.json({ error: "boom" }, 500));

  expect((await app.request("/guarded/boom")).status).toBe(500);
  expect((await app.request("/guarded/boom")).status).toBe(500);
});

test("an undefined maxConcurrent leaves the concurrency gate off", async () => {
  const g = gate();
  const app = appWith({ max: 0, windowMs: 60_000, bucket: "t5", trustProxy: false }, () => g.opened);
  const first = app.request("/guarded/ok");
  await new Promise((resolve) => setImmediate(resolve));
  const second = app.request("/guarded/ok");
  g.release();
  expect((await first).status).toBe(200);
  expect((await second).status).toBe(200);
});
