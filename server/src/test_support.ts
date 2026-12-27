import { createApp } from "./app.ts";
import type { AppConfig } from "./config.ts";
import type { Db } from "./db/index.ts";
import { migratedTestDb } from "./db/test_database.ts";

/** A complete config for in-process tests: auth off, AI off, no backups. */
export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    version: "test",
    revision: "test",
    dataDir: "/tmp/worthnook-test",
    dbPath: ":memory:",
    timezone: "UTC",
    defaultCurrency: "INR",
    host: "127.0.0.1",
    port: 0,
    requireAuth: false,
    modelBaseUrl: "http://model.invalid/v1",
    modelId: "test-model",
    parseModelId: "test-model",
    askModelId: "test-model",
    modelParserReasoningEffort: "none",
    answerTokens: 8000,
    modelTimeoutMs: 1000,
    rateLimit: { aiPerMinute: 0, aiConcurrent: 0 },
    trustProxy: false,
    ai: { enabled: false },
    backup: { dir: "/tmp/worthnook-test/backups", intervalHours: 0, keep: 1 },
    ...overrides,
  };
}

export function testApp(overrides: Partial<AppConfig> = {}, db: Db = migratedTestDb()) {
  return { app: createApp({ db, config: testConfig(overrides) }), db };
}

/** JSON request helper: `send(app, "POST", "/api/v1/accounts", body)`. */
export async function send(
  app: ReturnType<typeof createApp>,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await app.request(path, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}
