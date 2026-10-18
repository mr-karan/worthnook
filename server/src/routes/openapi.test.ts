import { describe, expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import { buildOpenApiDocument } from "./openapi.ts";

describe("OpenAPI route registry", () => {
  test("normalises Hono parameters, deduplicates routes, and excludes docs internals", () => {
    const document = buildOpenApiDocument(
      [
        { method: "GET", path: "/api/v1/accounts/" },
        { method: "GET", path: "/api/v1/accounts/:id" },
        { method: "GET", path: "/api/v1/accounts/:id" },
        { method: "PATCH", path: "/api/v1/accounts/:id" },
        { method: "GET", path: "/api/v1/openapi.json" },
        { method: "GET", path: "/docs" },
        { method: "ALL", path: "/api/v1/*" },
      ],
      "test",
    );

    expect(document.info.version).toBe("test");
    expect(Object.keys(document.paths)).toEqual(["/api/v1/accounts", "/api/v1/accounts/{id}"]);
    const accountRoute = document.paths["/api/v1/accounts/{id}"];
    expect(accountRoute?.get).toBeDefined();
    expect(accountRoute?.patch).toBeDefined();
    expect(accountRoute?.get?.parameters).toContainEqual(
      expect.objectContaining({ name: "id", in: "path", required: true }),
    );
  });

  test("serves the mounted application surface and interactive reference without authentication", async () => {
    const app = createApp({
      db: {} as Db,
      config: {
        version: "integration-test",
        requireAuth: true,
        trustProxy: false,
        ai: { enabled: false },
        rateLimit: { aiPerMinute: 0 },
          } as unknown as AppConfig,
    });

    const specResponse = await app.request("/api/v1/openapi.json");
    expect(specResponse.status).toBe(200);
    const spec = (await specResponse.json()) as ReturnType<typeof buildOpenApiDocument>;
    expect(spec.info.version).toBe("integration-test");
    expect(Object.keys(spec.paths).length).toBeGreaterThan(20);
    expect(spec.paths["/api/v1/accounts"]?.get).toBeDefined();
    expect(spec.paths["/api/v1/transactions"]?.post).toBeDefined();
    expect(spec.paths["/api/v1/accounts"]?.get?.security).toEqual([{ ApiKeyAuth: [] }, { SessionCookie: [] }]);
    expect(spec.paths["/api/v1/auth/login"]?.post?.security).toEqual([]);

    const searchParams = spec.paths["/api/v1/transactions/search"]?.get?.parameters;
    expect(searchParams).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "uncategorised", in: "query", schema: { type: "boolean" } }),
      expect.objectContaining({ name: "limit", in: "query", schema: expect.objectContaining({ type: "integer", minimum: 1, maximum: 200 }) }),
    ]));
    expect(spec.paths["/api/v1/reviews/queue"]).toBeUndefined();
    expect(spec.paths["/api/v1/transactions/{id}"]?.get?.responses["200"]).toMatchObject({
      headers: { ETag: { schema: { type: "string" } } },
    });
    expect(spec.paths["/api/v1/transactions/{id}"]?.patch?.parameters).toContainEqual(
      expect.objectContaining({ name: "If-Match", in: "header", required: false }),
    );
    expect(spec.paths["/api/v1/reports/period"]?.get?.summary).toBe("Read period activity and breakdowns");
    expect(spec.paths["/api/v1/reports/period"]?.get?.description).toContain("731 days");
    expect(spec.paths["/api/v1/health"]?.get?.description).toContain("database");

    const docsResponse = await app.request("/api/v1/docs");
    expect(docsResponse.status).toBe(200);
    expect(await docsResponse.text()).toContain("/api/v1/openapi.json");
  });
});
