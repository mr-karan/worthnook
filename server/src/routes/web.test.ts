import { existsSync, mkdirSync, type readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";

// CI runs this suite before the web build, so only an index document is supplied and routing ignores generated output.
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<{ readFileSync: typeof readFileSync }>();
  return {
    ...fs,
    readFileSync: ((path: Parameters<typeof fs.readFileSync>[0], ...args: unknown[]) => {
      if (basename(String(path)) === "index.html") return "<!doctype html><title>Worthnook web app</title>";
      return (fs.readFileSync as (...arguments_: unknown[]) => unknown)(path, ...args);
    }) as typeof fs.readFileSync,
  };
});

const app = createApp({
  db: { run: () => undefined } as unknown as Db,
  config: {
    version: "0.1.0",
    revision: "test",
    trustProxy: false,
    ai: { enabled: false },
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig,
});

describe("web route namespace", () => {
  test("redirects the site root to the SPA under /app/", async () => {
    const response = await app.request("/");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app/");
  });

  test("serves the SPA under /app/ and on a reloaded deep link", async () => {
    for (const path of ["/app/", "/app/overview", "/app/transactions?range=all"]) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("cache-control")).toContain("no-cache");
      expect(await response.text()).toContain("Worthnook web app");
    }
  });

  test("answers a missing build file with 404, not the app shell", async () => {
    // A tab from an older release asks for chunks this build no longer has.
    for (const path of ["/app/assets/index-OLDHASH.js", "/app/assets/old.css", "/app/icon-old.png"]) {
      const response = await app.request(path);
      expect(response.status, path).toBe(404);
      expect(response.headers.get("content-type") ?? "", path).not.toContain("text/html");
    }
  });

  test("does not intercept unknown API paths or serve the public site", async () => {
    const unknown = await app.request("/api/v1/missing");
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("content-type")).toContain("application/json");
    expect((await unknown.json() as { code: string }).code).toBe("not_found");

    const apiOutsideVersion = await app.request("/api/missing");
    expect(apiOutsideVersion.status).toBe(404);
    expect(apiOutsideVersion.headers.get("content-type")).toContain("application/json");

    const docs = await app.request("/docs/");
    expect(docs.status).toBe(404);
  });
});

describe("transfer cost", () => {
  test("gzips a JSON response only for a client that accepts it", async () => {
    const plain = await app.request("/api/v1/openapi.json");
    expect(plain.headers.get("content-encoding")).toBeNull();
    const plainBody = await plain.text();

    const gzipped = await app.request("/api/v1/openapi.json", { headers: { "accept-encoding": "gzip, deflate, br" } });
    expect(gzipped.status).toBe(200);
    expect(gzipped.headers.get("content-encoding")).toBe("gzip");
    expect(gzipped.headers.get("vary")).toContain("Accept-Encoding");
    const body = Buffer.from(await gzipped.arrayBuffer());
    expect(body.length).toBeLessThan(plainBody.length / 4);
    expect(gunzipSync(body).toString("utf8")).toBe(plainBody);
  });

  test("lets a browser keep a hashed build asset for a year", async () => {
    const assets = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "webapp", "dist", "assets");
    const dist = dirname(assets);
    const created = !existsSync(dist);
    mkdirSync(assets, { recursive: true });
    const file = join(assets, "cache-test-0123abcd.js");
    writeFileSync(file, "export {};\n");
    try {
      const response = await app.request("/app/assets/cache-test-0123abcd.js");
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      const missing = await app.request("/app/assets/index-OLDHASH.js");
      expect(missing.headers.get("cache-control")).toBeNull();
      // The bare folder path falls through to the app shell, which must revalidate.
      const folder = await app.request("/app/assets");
      expect(folder.headers.get("cache-control")).not.toContain("immutable");
    } finally {
      rmSync(created ? dist : file, { recursive: true, force: true });
    }
  });
});
