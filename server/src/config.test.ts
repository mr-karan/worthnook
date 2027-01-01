import { afterEach, beforeEach, expect, test } from "vitest";

import packageJson from "../package.json" with { type: "json" };
import { ConfigError, isLoopbackHost, loadConfig, summarizeConfig } from "./config.ts";

// loadConfig reads process.env, so each test restores the keys it touches.
const KEYS = [
  "WORTHNOOK_PORT",
  "WORTHNOOK_HOST",
  "WORTHNOOK_HOST_PORT",
  "WORTHNOOK_PUBLIC_URL",
  "WORTHNOOK_TRUST_PROXY",
  "WORTHNOOK_REQUIRE_AUTH",
  "WORTHNOOK_DEMO_MODE",
  "WORTHNOOK_DEMO_USERNAME",
  "WORTHNOOK_DEMO_PASSWORD",
  "WORTHNOOK_DEFAULT_CURRENCY",
  "WORTHNOOK_TIMEZONE",
  "WORTHNOOK_ALLOW_AMBIENT_MODEL_KEYS",
  "WORTHNOOK_MODEL_API_KEY",
  "WORTHNOOK_MODEL_BASE_URL",
  "WORTHNOOK_MODEL_ID",
  "WORTHNOOK_PARSE_MODEL",
  "WORTHNOOK_ASK_MODEL",
  "WORTHNOOK_MODEL_PARSER_REASONING_EFFORT",
  "WORTHNOOK_MODEL_TIMEOUT_MS",
  "OPENROUTER_API_KEY",
  "OPENAI_API_KEY",
  "WORTHNOOK_AI_RATE_PER_MIN",
  "WORTHNOOK_AI_MAX_CONCURRENT",
  "WORTHNOOK_BUILD_REVISION",
  "WORTHNOOK_DATA_DIR",
  "WORTHNOOK_BACKUP_DIR",
  "WORTHNOOK_BACKUP_INTERVAL_HOURS",
  "WORTHNOOK_BACKUP_KEEP",
  "WORTHNOOK_HTTP_API_KEY",
  "WORTHNOOK_TELEGRAM_BOT_TOKEN",
  "WORTHNOOK_TELEGRAM_CHAT_ID",
];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = {};
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

test("defaults load without any env", () => {
  const c = loadConfig();
  expect(c.port).toBe(8787);
  expect(c.ai.enabled).toBe(false);
  expect(c.defaultCurrency).toBe("INR");
  expect(c.timezone).toBe("UTC");
  expect(c.requireAuth).toBe(false);
  expect(summarizeConfig(c).auth).toBe("OPEN (no login or key), loopback only");
});

test("empty Compose values keep the defaults and the host port does not change the server port", () => {
  const defaults = loadConfig();
  for (const key of KEYS) process.env[key] = "";
  process.env.WORTHNOOK_HOST_PORT = "8801";
  expect(loadConfig()).toEqual(defaults);
});

test("an invalid currency or timezone refuses startup", () => {
  process.env.WORTHNOOK_DEFAULT_CURRENCY = "jpy";
  expect(loadConfig().defaultCurrency).toBe("JPY");
  process.env.WORTHNOOK_DEFAULT_CURRENCY = "NOPE";
  expect(() => loadConfig()).toThrow('config: WORTHNOOK_DEFAULT_CURRENCY must be a currency code such as INR, got "NOPE"');
  process.env.WORTHNOOK_DEFAULT_CURRENCY = "USD";
  process.env.WORTHNOOK_TIMEZONE = "Mars/Olympus";
  expect(() => loadConfig()).toThrow('config: WORTHNOOK_TIMEZONE must be a timezone such as Europe/London, got "Mars/Olympus"');
});

test("a malformed port fails fast", () => {
  process.env.WORTHNOOK_PORT = "not-a-number";
  expect(() => loadConfig()).toThrow(/WORTHNOOK_PORT must be an integer/);
});

test("port out of range fails fast", () => {
  process.env.WORTHNOOK_PORT = "99999";
  expect(() => loadConfig()).toThrow(/WORTHNOOK_PORT must be from 1 to 65535, got "99999"/);
});

test("model timeout must be between 1 ms and 5 minutes", () => {
  process.env.WORTHNOOK_MODEL_TIMEOUT_MS = "0";
  expect(() => loadConfig()).toThrow(/WORTHNOOK_MODEL_TIMEOUT_MS must be from 1 to 300000/);
  process.env.WORTHNOOK_MODEL_TIMEOUT_MS = "300001";
  expect(() => loadConfig()).toThrow(/WORTHNOOK_MODEL_TIMEOUT_MS/);
  process.env.WORTHNOOK_MODEL_TIMEOUT_MS = "70000";
  expect(loadConfig().modelTimeoutMs).toBe(70_000);
});

test("a public address must be a whole origin, and one with a password in it is not echoed", () => {
  for (const value of ["budget.example.com", "ftp://budget.example.com", "https://budget.example.com/app", "https://me:s3cr3t@budget.example.com"]) {
    process.env.WORTHNOOK_PUBLIC_URL = value;
    const refused = (() => { try { loadConfig(); } catch (error) { return error as Error; } })();
    expect(refused, value).toBeInstanceOf(ConfigError);
    expect(refused!.message).toMatch(/WORTHNOOK_PUBLIC_URL must start with https/);
    expect(refused!.message).not.toContain("s3cr3t");
  }
  process.env.WORTHNOOK_PUBLIC_URL = "https://budget.example.com";
  expect(summarizeConfig(loadConfig())).toMatchObject({ publicUrl: "https://budget.example.com", trustProxy: false, backupDir: "../data/backups" });
});

test("requireAuth needs no static key: owner sessions are enough", () => {
  process.env.WORTHNOOK_REQUIRE_AUTH = "true";
  const c = loadConfig();
  expect(c.requireAuth).toBe(true);
  expect(summarizeConfig(c).auth).toBe("required (session cookie or Bearer token)");
});

test("ambient model keys are only read when explicitly allowed", () => {
  process.env.OPENROUTER_API_KEY = "or-key";
  expect(loadConfig().ai.enabled).toBe(false);
  process.env.WORTHNOOK_ALLOW_AMBIENT_MODEL_KEYS = "true";
  expect(loadConfig().ai.enabled).toBe(true);
});

test("WORTHNOOK_MODEL_BASE_URL with embedded credentials is refused, never echoed back", () => {
  process.env.WORTHNOOK_MODEL_BASE_URL = "https://user:s3cr3t@provider.example/v1";
  expect(() => loadConfig()).toThrow(/must not contain credentials/);
  try {
    loadConfig();
  } catch (error) {
    // summarizeConfig prints this field at boot, so the error must not become a second leak.
    expect((error as Error).message).not.toContain("s3cr3t");
  }
});

test("invalid model reasoning effort fails fast", () => {
  process.env.WORTHNOOK_MODEL_PARSER_REASONING_EFFORT = "turbo";
  expect(() => loadConfig()).toThrow(/PARSER_REASONING_EFFORT must be one of/);
});

test("loopback detection covers the forms a bind address takes", () => {
  for (const host of ["127.0.0.1", "127.0.0.2", "localhost", "LOCALHOST", "::1", "[::1]", "::ffff:127.0.0.1"]) {
    expect(isLoopbackHost(host), host).toBe(true);
  }
  for (const host of ["0.0.0.0", "::", "192.168.1.10", "10.0.0.5", "worthnook.example", "128.0.0.1"]) {
    expect(isLoopbackHost(host), host).toBe(false);
  }
});

test("a network-reachable bind requires auth by default", () => {
  process.env.WORTHNOOK_HOST = "0.0.0.0";
  expect(loadConfig().requireAuth).toBe(true);
  expect(summarizeConfig(loadConfig()).auth).toBe("required (session cookie or Bearer token)");
});

test("a loopback bind still starts keyless for local development", () => {
  process.env.WORTHNOOK_HOST = "127.0.0.1";
  expect(loadConfig().requireAuth).toBe(false);
  process.env.WORTHNOOK_HOST = "::1";
  expect(loadConfig().requireAuth).toBe(false);
});

test("an operator can still run open on a reachable bind, and the log says so", () => {
  process.env.WORTHNOOK_HOST = "0.0.0.0";
  process.env.WORTHNOOK_REQUIRE_AUTH = "false";
  const c = loadConfig();
  expect(c.requireAuth).toBe(false);
  expect(summarizeConfig(c).auth).toBe("OPEN (no login or key), NETWORK-REACHABLE on 0.0.0.0");
});

// The removed owner key may linger in an operator's env file; it must neither fail boot nor change the posture.
test("a leftover WORTHNOOK_HTTP_API_KEY is ignored", () => {
  process.env.WORTHNOOK_HTTP_API_KEY = "k";
  process.env.WORTHNOOK_HOST = "127.0.0.1";
  const open = loadConfig();
  expect(open.requireAuth).toBe(false);
  expect(Object.values(open)).not.toContain("k");
  process.env.WORTHNOOK_HOST = "0.0.0.0";
  expect(loadConfig().requireAuth).toBe(true);
});

test("the release version comes from package.json, and the revision from the build", () => {
  // Health must distinguish a release from the exact build revision.
  expect(loadConfig().version).toBe(packageJson.version);
  expect(loadConfig().revision).toBe("dev");
  process.env.WORTHNOOK_BUILD_REVISION = "9c1f4c7a2b6e";
  expect(loadConfig().revision).toBe("9c1f4c7a2b6e");
  expect(summarizeConfig(loadConfig()).revision).toBe("9c1f4c7a2b6e");
});

test("the model cost guard has a per-minute and an in-flight ceiling", () => {
  const c = loadConfig();
  expect(c.rateLimit.aiPerMinute).toBe(30);
  expect(c.rateLimit.aiConcurrent).toBe(4);
  process.env.WORTHNOOK_AI_RATE_PER_MIN = "5";
  process.env.WORTHNOOK_AI_MAX_CONCURRENT = "2";
  expect(loadConfig().rateLimit).toEqual({ aiPerMinute: 5, aiConcurrent: 2 });
  process.env.WORTHNOOK_AI_MAX_CONCURRENT = "many";
  expect(() => loadConfig()).toThrow(/WORTHNOOK_AI_MAX_CONCURRENT must be an integer/);
});

test("backups default to daily, 14 generations, under the data dir", () => {
  process.env.WORTHNOOK_DATA_DIR = "/srv/worthnook";
  expect(loadConfig().backup).toEqual({ dir: "/srv/worthnook/backups", intervalHours: 24, keep: 14 });
  process.env.WORTHNOOK_BACKUP_DIR = "/mnt/backups";
  process.env.WORTHNOOK_BACKUP_INTERVAL_HOURS = "6";
  process.env.WORTHNOOK_BACKUP_KEEP = "1";
  expect(loadConfig().backup).toEqual({ dir: "/mnt/backups", intervalHours: 6, keep: 1 });
});

test("a zero backup interval turns the schedule off", () => {
  process.env.WORTHNOOK_BACKUP_INTERVAL_HOURS = "0";
  expect(loadConfig().backup.intervalHours).toBe(0);
});

test("malformed backup settings fail startup", () => {
  for (const [name, value, error] of [
    ["WORTHNOOK_BACKUP_INTERVAL_HOURS", "-1", /WORTHNOOK_BACKUP_INTERVAL_HOURS must be from 0 to 168/],
    ["WORTHNOOK_BACKUP_INTERVAL_HOURS", "1.5", /WORTHNOOK_BACKUP_INTERVAL_HOURS must be an integer/],
    ["WORTHNOOK_BACKUP_INTERVAL_HOURS", "daily", /WORTHNOOK_BACKUP_INTERVAL_HOURS must be an integer/],
    ["WORTHNOOK_BACKUP_INTERVAL_HOURS", "169", /WORTHNOOK_BACKUP_INTERVAL_HOURS must be from 0 to 168/],
    ["WORTHNOOK_BACKUP_KEEP", "0", /WORTHNOOK_BACKUP_KEEP must be at least 1/],
    ["WORTHNOOK_BACKUP_KEEP", "2.5", /WORTHNOOK_BACKUP_KEEP must be an integer/],
  ] as const) {
    process.env[name] = value;
    expect(() => loadConfig(), `${name}=${value}`).toThrow(error);
    delete process.env[name];
  }
});

test("a model key alone uses OpenRouter and the evaluated default model", () => {
  process.env.WORTHNOOK_MODEL_API_KEY = "test-key";
  const config = loadConfig();
  expect(config.ai.enabled).toBe(true);
  expect(config.modelBaseUrl).toBe("https://openrouter.ai/api/v1");
  expect(config.modelId).toBe("deepseek/deepseek-v4.1-flash");
});

test("Quick Log and Ask may each name a model, else they use WORTHNOOK_MODEL_ID", () => {
  process.env.WORTHNOOK_MODEL_API_KEY = "test-key";
  process.env.WORTHNOOK_MODEL_ID = "base";
  expect(loadConfig()).toMatchObject({ modelId: "base", parseModelId: "base", askModelId: "base" });
  process.env.WORTHNOOK_PARSE_MODEL = "fast";
  process.env.WORTHNOOK_ASK_MODEL = "strong";
  expect(loadConfig()).toMatchObject({ modelId: "base", parseModelId: "fast", askModelId: "strong" });
});

test("no model key leaves AI off and needs no model settings", () => {
  process.env.WORTHNOOK_MODEL_BASE_URL = "http://ollama:11434/v1";
  expect(loadConfig().ai.enabled).toBe(false);
});

test("another provider must name its model, so a guessed name never reaches it", () => {
  process.env.WORTHNOOK_MODEL_API_KEY = "test-key";
  process.env.WORTHNOOK_MODEL_BASE_URL = "http://ollama:11434/v1";
  expect(() => loadConfig()).toThrow(/WORTHNOOK_MODEL_ID/);
  process.env.WORTHNOOK_MODEL_ID = "qwen3:32b";
  expect(loadConfig().modelId).toBe("qwen3:32b");
});

test("an ambient OpenAI key points at OpenAI and still needs a model name", () => {
  process.env.WORTHNOOK_ALLOW_AMBIENT_MODEL_KEYS = "true";
  process.env.OPENAI_API_KEY = "test-key";
  expect(() => loadConfig()).toThrow(/WORTHNOOK_MODEL_ID/);
  process.env.WORTHNOOK_MODEL_ID = "gpt-5.6-mini";
  expect(loadConfig().modelBaseUrl).toBe("https://api.openai.com/v1");
});

test("Telegram alerts need both the bot token and the chat", () => {
  expect(loadConfig().telegram).toBeUndefined();
  process.env.WORTHNOOK_TELEGRAM_BOT_TOKEN = "123:secret";
  expect(() => loadConfig()).toThrow("or neither");
  process.env.WORTHNOOK_TELEGRAM_CHAT_ID = "42";
  expect(loadConfig().telegram).toEqual({ botToken: "123:secret", chatId: "42" });
  expect(JSON.stringify(summarizeConfig(loadConfig()))).not.toContain("secret");
});
