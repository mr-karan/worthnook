import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "./app.ts";
import type { AppConfig } from "./config.ts";
import * as schema from "./db/schema.ts";
import { memoryDatabase } from "./db/test_database.ts";
import { CAPTURES_PAGE_MAX, NAME_MAX_CHARS, QUICK_ENTRY_TEXT_MAX_CHARS, TEXT_MAX_CHARS } from "./limits.ts";

interface Property { maxLength?: number; anyOf?: { maxLength?: number }[] }
interface Schema { properties: Record<string, Property> }
interface Operation {
  requestBody?: { content: Record<string, { schema: Schema }> };
  parameters?: { name: string; schema: { maximum?: number } }[];
}

/** The web client imports these bounds, so the server must enforce exactly them. */
test("the published API enforces the limits the web client imports", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = { ai: { enabled: false }, rateLimit: { aiPerMinute: 0 } } as unknown as AppConfig;
  try {
    const app = createApp({ db, config });
    const spec = await (await app.request("/api/v1/openapi.json")).json() as { paths: Record<string, Record<string, Operation>> };
    // A nullable field publishes its bound inside anyOf.
    const maxLength = (path: string, field: string) => {
      const property = spec.paths[path]?.post?.requestBody?.content["application/json"]?.schema.properties[field];
      return property?.maxLength ?? property?.anyOf?.find((branch) => branch.maxLength !== undefined)?.maxLength;
    };
    expect(maxLength("/api/v1/transactions", "payeeName")).toBe(NAME_MAX_CHARS);
    expect(maxLength("/api/v1/transactions", "notes")).toBe(TEXT_MAX_CHARS);
    expect(maxLength("/api/v1/accounts", "name")).toBe(NAME_MAX_CHARS);
    expect(maxLength("/api/v1/ai/quick-entry/parse", "text")).toBe(QUICK_ENTRY_TEXT_MAX_CHARS);
    const limit = spec.paths["/api/v1/captures"]?.get?.parameters?.find((parameter) => parameter.name === "limit");
    expect(limit?.schema.maximum).toBe(CAPTURES_PAGE_MAX);
    expect((await app.request(`/api/v1/captures?limit=${CAPTURES_PAGE_MAX}`)).status).toBe(200);
    expect((await app.request(`/api/v1/captures?limit=${CAPTURES_PAGE_MAX + 1}`)).status).toBe(400);
  } finally {
    sqlite.close();
  }
});
