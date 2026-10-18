import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { createApp } from "../app.ts";
import { createKey } from "../auth/keys.ts";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { createWebAuth } from "../auth/sessions.ts";
import { insertUsers, TEST_SECRET } from "../auth/test_users.ts";
import type { AppConfig } from "../config.ts";
import { configureSqliteConnection } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import packageJson from "../../package.json" with { type: "json" };

export const TEST_ORIGIN = "https://worthnook.example.test";

export async function startTestServer(options: { trustProxy?: boolean; aiPerMinute?: number; fetchClientMetadata?: ClientMetadataResourceFetch } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "worthnook-mcp-"));
  const sqlite = new Database(join(directory, "ledger.sqlite"));
  configureSqliteConnection(sqlite);
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: resolve(import.meta.dirname, "../../drizzle") });
  insertUsers(db, [{ id: "first", name: "First", username: "first" }, { id: "second", name: "Second", username: "second" }]);
  const config: AppConfig = {
    version: packageJson.version, revision: "mcp-test", dataDir: directory, dbPath: join(directory, "ledger.sqlite"),
    timezone: "Asia/Kolkata", defaultCurrency: "INR", currencyMinorDigits: 2, host: "127.0.0.1", port: 0,
    requireAuth: true, modelBaseUrl: "http://127.0.0.1:1", modelId: "fixture",
    modelParserReasoningEffort: "low", modelTimeoutMs: 1000, rateLimit: { aiPerMinute: options.aiPerMinute ?? 100, aiConcurrent: 100 },
    trustProxy: options.trustProxy ?? false, webSession: { trustedOrigins: [TEST_ORIGIN], secureCookies: false },
    ai: { enabled: false }, transcribe: null, backup: null,
  };
  const web = createWebAuth({
    db, policy: config.webSession, secret: TEST_SECRET,
    ...(options.fetchClientMetadata ? { fetchClientMetadata: options.fetchClientMetadata } : {}),
  });
  const app = createApp({ db, config, web });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request, server) => app.fetch(request, { server }) });
  const first = await createKey(web, "first", { name: "first fixture", scopes: ["read", "write"] });
  const second = await createKey(web, "second", { name: "second fixture", scopes: ["read", "write"] });
  return {
    app, server, config, web, db, sqlite, directory, base: server.url.origin, first, second,
    close: async () => { await server.stop(true); sqlite.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}
