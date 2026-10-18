import { drizzle } from "drizzle-orm/bun-sqlite";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as tables from "../db/schema.ts";
import { ROUTE_SCOPES, SESSION_ROUTES } from "./scopes.ts";
import { memoryDatabase } from "../db/test_database.ts";

const PUBLIC = new Set([
  "GET /api/v1/health", "GET /api/v1/openapi.json", "GET /api/v1/docs",
  "GET /api/v1/auth/status", "POST /api/v1/auth/login", "POST /api/v1/auth/logout",
  "POST /api/v1/auth/setup",
]);

function registeredApiRoutes(): Set<string> {
  const db = drizzle(memoryDatabase(), { schema: tables });
  const config = { ai: { enabled: true }, rateLimit: { aiPerMinute: 1, aiConcurrent: 1 } } as AppConfig;
  const app = createApp({ db, config });
  return new Set(app.routes
    .filter((route) => route.method !== "ALL" && route.path.startsWith("/api/v1/"))
    .map((route) => `${route.method} ${route.path}`)
    .filter((key) => !PUBLIC.has(key) && !SESSION_ROUTES.has(key)));
}

test("every registered API route has a key scope, so a new route cannot ship unclassified", () => {
  const unclassified = [...registeredApiRoutes()].filter((key) => ROUTE_SCOPES[key] === undefined);
  expect(unclassified).toEqual([]);
});

test("the scope map names no route the server does not serve", () => {
  const routes = registeredApiRoutes();
  expect(Object.keys(ROUTE_SCOPES).filter((key) => !routes.has(key))).toEqual([]);
  expect(Object.keys(ROUTE_SCOPES).filter((key) => SESSION_ROUTES.has(key))).toEqual([]);
});

test("every change is write, and every GET is read except key management", () => {
  for (const [key, scope] of Object.entries(ROUTE_SCOPES)) {
    const method = key.split(" ")[0];
    const expected = method === "GET" && key !== "GET /api/v1/keys" ? "read" : "write";
    expect(scope, key).toBe(expected);
  }
});
