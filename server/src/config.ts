
import packageJson from "../package.json" with { type: "json" };
import { logLevel } from "./log.ts";

const PACKAGE_VERSION: string = packageJson.version;

/** Something the operator must fix before the server can start. The message names the setting. */
export class ConfigError extends Error {}

function getEnv(name: string, fallback: string): string {
  return getOptionalEnv(name) ?? fallback;
}

function getOptionalEnv(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off"]);

/** An env typo must crash on boot, not silently mean "no". */
function getBooleanEnv(name: string, fallback: boolean): boolean {
  const value = getOptionalEnv(name);
  if (!value) return fallback;
  const normalized = value.toLowerCase();
  if (TRUE_VALUES.has(normalized)) return true;
  if (FALSE_VALUES.has(normalized)) return false;
  throw new ConfigError(`config: ${name} must be true or false, got "${value}"`);
}

/** Strict integer env: a malformed value crashes on boot instead of becoming NaN. */
function getIntEnv(name: string, fallback: number, min = -Infinity, max = Infinity): number {
  const raw = getOptionalEnv(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) {
    throw new ConfigError(`config: ${name} must be an integer, got "${raw}"`);
  }
  if (n < min || n > max) {
    throw new ConfigError(`config: ${name} must be ${max === Infinity ? `at least ${min}` : `from ${min} to ${max}`}, got "${raw}"`);
  }
  return n;
}

export function currencyMinorDigits(currency: string): number {
  const code = currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new Error("currency must be a three-letter ISO 4217 code");
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code })
      .resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    throw new Error(`currency ${code} is not supported by this runtime`);
  }
}

/** Anything unrecognised counts as reachable, so a doubtful value fails towards requiring a key. */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "localhost") return true;
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
  const v4 = normalized.startsWith("::ffff:") ? normalized.slice("::ffff:".length) : normalized;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

export function validatedTimezone(timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: timezone }).resolvedOptions().timeZone;
  } catch {
    throw new Error(`timezone ${timezone} is not supported by this runtime`);
  }
}

export interface AppConfig {
  version: string;
  /** Git SHA the image was built from, "dev" from a working tree; health reports it. */
  revision: string;
  dataDir: string;
  dbPath: string;
  /** Seed for settings on first boot; settings owns both afterwards, and the currency stays locked. */
  timezone: string;
  defaultCurrency: string;
  host: string;
  port: number;
  /** Defaults to true on a non-loopback bind so a reachable server is never open by accident. */
  requireAuth: boolean;
  publicUrl?: string;
  demo?: { username: string; password: string };
  modelBaseUrl: string;
  modelId: string;
  /** WORTHNOOK_PARSE_MODEL for Quick Log, which wants a fast model; defaults to modelId. */
  parseModelId: string;
  /** WORTHNOOK_ASK_MODEL for Ask, which may want a stronger one; defaults to modelId. */
  askModelId: string;
  /** Most tokens one answer may use, thinking included. OpenRouter reserves this much credit for each request. */
  answerTokens: number;
  /** Unset means a keyless local Ollama setup; `ai.enabled` gates `/api/v1/ai/*` on it. */
  modelApiKey?: string;
  modelParserReasoningEffort: ModelReasoningEffort;
  /** Per-call LLM timeout in ms. */
  modelTimeoutMs: number;
  /** `aiPerMinute` is a fixed window per caller IP; `aiConcurrent` caps in-flight requests server-wide; 0 disables either. */
  rateLimit: { aiPerMinute: number; aiConcurrent: number };
  /** Trust X-Forwarded-For for rate-limit keying; set only behind a proxy. */
  trustProxy: boolean;
  ai: { enabled: boolean };
  /** Unset sends no alerts. */
  telegram?: { botToken: string; chatId: string };
  backup: BackupSchedule;
}

export interface BackupSchedule {
  dir: string;
  /** 0 makes no backups. */
  intervalHours: number;
  keep: number;
}

export const MODEL_REASONING_EFFORTS = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type ModelReasoningEffort = (typeof MODEL_REASONING_EFFORTS)[number];

function getModelReasoningEffort(
  name: string,
  fallback: ModelReasoningEffort,
): ModelReasoningEffort {
  const raw = getOptionalEnv(name);
  if (!raw) return fallback;
  if ((MODEL_REASONING_EFFORTS as readonly string[]).includes(raw)) {
    return raw as ModelReasoningEffort;
  }
  throw new ConfigError(
    `config: ${name} must be one of ${MODEL_REASONING_EFFORTS.join(", ")}, got "${raw}"`,
  );
}

/** Reasoning request shapes differ by provider: OpenAI `reasoning_effort`, OpenRouter a nested `reasoning` object. */
export function reasoningFormatForModel(
  config: Pick<AppConfig, "modelBaseUrl" | "modelId">,
): "openai" | "openrouter" | undefined {
  const model = config.modelId.replace(/^openai\//, "");
  if (!model.startsWith("gpt-5.6")) return undefined;
  if (config.modelBaseUrl.includes("openrouter.ai")) return "openrouter";
  if (config.modelBaseUrl.includes("api.openai.com")) return "openai";
  return undefined;
}

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
/** `just eval-ai` on 2027-01-01: as accurate as Claude Haiku 5.5 to one answer in 54, in half a second and not 1.3. */
export const DEFAULT_OPENROUTER_MODEL = "deepseek/deepseek-v4.1-flash";
const DEFAULT_ANSWER_TOKENS = 8000;

function isOpenRouter(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === "openrouter.ai";
  } catch {
    throw new ConfigError("config: WORTHNOOK_MODEL_BASE_URL must be an address such as https://openrouter.ai/api/v1");
  }
}

/** Names the setting in the error of a check that is shared with the app. */
function checked<T>(name: string, value: string, rule: string, check: (value: string) => T): T {
  try {
    return check(value);
  } catch {
    throw new ConfigError(`config: ${name} must be ${rule}, got "${value}"`);
  }
}

export function loadConfig(): AppConfig {
  const dataDir = getEnv("WORTHNOOK_DATA_DIR", "../data");
  const dbPath = getEnv("WORTHNOOK_DB_PATH", `${dataDir}/worthnook.db`);
  const allowAmbientModelKeys = getBooleanEnv(
    "WORTHNOOK_ALLOW_AMBIENT_MODEL_KEYS",
    false,
  );
  // OPENROUTER_API_KEY / OPENAI_API_KEY count only when ambient keys are allowed; an explicit WORTHNOOK_MODEL_API_KEY wins.
  const ambient = (name: string) => allowAmbientModelKeys ? getOptionalEnv(name) : undefined;
  const openRouterApiKey = ambient("OPENROUTER_API_KEY");
  const openAiApiKey = ambient("OPENAI_API_KEY");
  const realModelApiKey = getOptionalEnv("WORTHNOOK_MODEL_API_KEY") ?? openRouterApiKey ?? openAiApiKey;

  const modelBaseUrl = getOptionalEnv("WORTHNOOK_MODEL_BASE_URL") ?? ambient("OPENROUTER_BASE_URL") ?? ambient("OPENAI_BASE_URL")
    ?? (openAiApiKey && !openRouterApiKey ? "https://api.openai.com/v1" : OPENROUTER_BASE_URL);
  // summarizeConfig prints this URL at boot, so credentials in it would leak into the log.
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(modelBaseUrl)) {
    throw new ConfigError("config: WORTHNOOK_MODEL_BASE_URL must not contain credentials");
  }
  const explicitModelId = getOptionalEnv("WORTHNOOK_MODEL_ID");
  // Only OpenRouter gets a default model; a guessed name on another provider fails on the first request instead of at boot.
  if (realModelApiKey && !explicitModelId && !isOpenRouter(modelBaseUrl)) {
    throw new ConfigError("config: set WORTHNOOK_MODEL_ID, because only OpenRouter has a default model");
  }
  const modelId = explicitModelId ?? DEFAULT_OPENROUTER_MODEL;
  const port = getIntEnv("WORTHNOOK_PORT", 8787, 1, 65535);
  const defaultCurrency = getEnv("WORTHNOOK_DEFAULT_CURRENCY", "INR").toUpperCase();
  checked("WORTHNOOK_DEFAULT_CURRENCY", defaultCurrency, "a currency code such as INR", currencyMinorDigits);
  const timezone = checked("WORTHNOOK_TIMEZONE", getEnv("WORTHNOOK_TIMEZONE", "UTC"), "a timezone such as Europe/London", validatedTimezone);
  const modelTimeoutMs = getIntEnv("WORTHNOOK_MODEL_TIMEOUT_MS", 60_000, 1, 300_000);
  const modelParserReasoningEffort = getModelReasoningEffort(
    "WORTHNOOK_MODEL_PARSER_REASONING_EFFORT",
    "none",
  );
  const host = getEnv("WORTHNOOK_HOST", "127.0.0.1");
  // A reachable server must not run open: the ledger and the paid model are one unauthenticated request away.
  const reachable = !isLoopbackHost(host);
  const publicUrl = getOptionalEnv("WORTHNOOK_PUBLIC_URL");
  if (publicUrl) {
    const url = URL.parse(publicUrl);
    if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      // Not echoed, because it can hold a password.
      throw new ConfigError("config: WORTHNOOK_PUBLIC_URL must start with https:// or http:// and end after the host, such as https://budget.example.com");
    }
  }
  const requireAuth = getBooleanEnv("WORTHNOOK_REQUIRE_AUTH", reachable);
  let demo: AppConfig["demo"];
  if (getBooleanEnv("WORTHNOOK_DEMO_MODE", false)) {
    const username = getOptionalEnv("WORTHNOOK_DEMO_USERNAME");
    const password = getOptionalEnv("WORTHNOOK_DEMO_PASSWORD");
    if (!username || !password) {
      throw new ConfigError("config: demo mode requires WORTHNOOK_DEMO_USERNAME and WORTHNOOK_DEMO_PASSWORD");
    }
    demo = { username, password };
  }
  const botToken = getOptionalEnv("WORTHNOOK_TELEGRAM_BOT_TOKEN"), chatId = getOptionalEnv("WORTHNOOK_TELEGRAM_CHAT_ID");
  if (!botToken !== !chatId) throw new ConfigError("config: set both WORTHNOOK_TELEGRAM_BOT_TOKEN and WORTHNOOK_TELEGRAM_CHAT_ID, or neither");
  const backupDir = getEnv("WORTHNOOK_BACKUP_DIR", `${dataDir}/backups`);
  // One timer waits the whole interval, so the 32-bit timer limit applies; a week is the cap.
  const backupIntervalHours = getIntEnv("WORTHNOOK_BACKUP_INTERVAL_HOURS", 24, 0, 168);
  const backupKeep = getIntEnv("WORTHNOOK_BACKUP_KEEP", 14, 1);
  return {
    version: PACKAGE_VERSION,
    revision: getEnv("WORTHNOOK_BUILD_REVISION", "dev"),
    dataDir,
    dbPath,
    timezone,
    defaultCurrency,
    host,
    port,
    requireAuth,
    publicUrl,
    demo,
    modelBaseUrl,
    modelId,
    parseModelId: getOptionalEnv("WORTHNOOK_PARSE_MODEL") ?? modelId,
    askModelId: getOptionalEnv("WORTHNOOK_ASK_MODEL") ?? modelId,
    answerTokens: DEFAULT_ANSWER_TOKENS,
    modelApiKey: realModelApiKey,
    modelParserReasoningEffort,
    modelTimeoutMs,
    rateLimit: {
      aiPerMinute: getIntEnv("WORTHNOOK_AI_RATE_PER_MIN", 30),
      aiConcurrent: getIntEnv("WORTHNOOK_AI_MAX_CONCURRENT", 4),
    },
    trustProxy: getBooleanEnv("WORTHNOOK_TRUST_PROXY", false),
    ai: { enabled: Boolean(realModelApiKey) },
    telegram: botToken && chatId ? { botToken, chatId } : undefined,
    backup: { dir: backupDir, intervalHours: backupIntervalHours, keep: backupKeep },
  };
}

function hostOnly(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "invalid";
  }
}

/** Log-safe view of the config; never prints secrets. */
export function summarizeConfig(config: AppConfig): Record<string, unknown> {
  return {
    version: config.version,
    revision: config.revision,
    host: config.host,
    port: config.port,
    dbPath: config.dbPath.replace(/^.*\//, ".../"),
    backupDir: config.backup.dir,
    publicUrl: config.publicUrl ?? null,
    trustProxy: config.trustProxy,
    logLevel: logLevel(),
    timezone: config.timezone,
    // Names an open server and whether anyone but this machine can reach it.
    auth: config.requireAuth
      ? "required (session cookie or Bearer token)"
      : isLoopbackHost(config.host)
        ? "OPEN (no login or key), loopback only"
        : `OPEN (no login or key), NETWORK-REACHABLE on ${config.host}`,
    ai: config.ai.enabled
      ? {
          enabled: true,
          modelHost: hostOnly(config.modelBaseUrl),
          model: config.modelId,
          parseModel: config.parseModelId,
          askModel: config.askModelId,
          parserReasoning: config.modelParserReasoningEffort,
        }
      : { enabled: false },
  };
}
