import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import * as tables from "../db/schema.ts";
import { memoryDatabase } from "../db/test_database.ts";

const SOURCE = join(import.meta.dirname, "..");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

// Every error goes through jsonError (src/errors.ts) or a thrown DomainError,
// so no handler can answer { error } without a code. The OAuth protocol's own
// { error, error_description } bodies follow RFC 6749 and are the one exception.
test("no handler builds an error body by hand", () => {
  const offenders = sourceFiles(SOURCE).flatMap((file) => {
    if (file.endsWith("/errors.ts")) return [];
    const text = readFileSync(file, "utf8");
    return [...text.matchAll(/c\.json\(\s*\{\s*error\b[^}]*\}/g)]
      .filter((match) => !match[0].includes("error_description"))
      .map((match) => `${relative(SOURCE, file)}:${text.slice(0, match.index).split("\n").length}`);
  });
  expect(offenders).toEqual([]);
});

interface Schema { $ref?: string; properties?: Record<string, { enum?: unknown[] }>; required?: string[] }
interface Spec {
  paths: Record<string, Record<string, { responses: Record<string, { $ref?: string; content?: Record<string, { schema: Schema }> }> }>>;
  components: { responses: Record<string, { description: string }> };
}

test("every documented error response names its codes", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema: tables });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = { version: "test", revision: "test", timezone: "UTC", defaultCurrency: "INR", currencyMinorDigits: 2,
    ai: { enabled: true }, rateLimit: { aiPerMinute: 100, aiConcurrent: 100 } } as AppConfig;
  try {
    const spec = await (await createApp({ db, config }).request("/api/v1/openapi.json")).json() as Spec;
    const missing: string[] = [];
    for (const [path, operations] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        for (const [status, response] of Object.entries(operation.responses)) {
          if (Number(status) < 400) continue;
          if (response.$ref) {
            const shared = spec.components.responses[response.$ref.split("/").at(-1) ?? ""];
            if (!shared?.description.includes("Codes: ")) missing.push(`${method} ${path} ${status}`);
            continue;
          }
          const schema = response.content?.["application/json"]?.schema;
          const codes = schema?.properties?.code?.enum ?? [];
          if (codes.length === 0 || !schema?.required?.includes("code")) missing.push(`${method} ${path} ${status}`);
        }
      }
    }
    expect(missing).toEqual([]);
  } finally {
    sqlite.close();
  }
});
