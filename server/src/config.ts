
import { z } from "zod";

import packageJson from "../package.json" with { type: "json" };

const PACKAGE_VERSION: string = packageJson.version;

function getEnv(name: string, fallback: string): string {
  return getOptionalEnv(name) ?? fallback;
}

function getOptionalEnv(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

function getFirstOptionalEnv(...names: string[]): string | undefined {
  for (const name of names) {
    const value = getOptionalEnv(name);
    if (value) return value;
  }
  return undefined;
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
  throw new Error(`config: ${name} must be true or false, got "${value}"`);
}

/** Strict integer env: a malformed value crashes on boot instead of becoming NaN. */
function getIntEnv(name: string, fallback: number): number {
  const raw = getOptionalEnv(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n)) {
    throw new Error(`config: ${name} must be an integer, got "${raw}"`);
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

/**
 * True when a bind address is reachable only from this machine. Anything unrecognised counts as
 * reachable, so a doubtful value fails towards requiring a key.
 */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized === "localhost") return true;
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
  const v4 = normalized.startsWith("::ffff:") ? normalized.slice("::ffff:".length) : normalized;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

function validatedTimezone(timezone: string): string {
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
  timezone: string;
  defaultCurrency: string;
  currencyMinorDigits: number;
  host: string;
  port: number;
  /** Defaults to true on a non-loopback bind so a reachable server is never open by accident. */
  requireAuth: boolean;
  demo?: { username: string; password: string };
  modelBaseUrl: string;
  modelId: string;
  /** Unset means a keyless local Ollama setup; `ai.enabled` gates `/api/v1/ai/*` on it. */
  modelApiKey?: string;
  /** Decision model for single-choice judgements such as a category. Off unless a key is set,
   *  because it sends transaction text to that provider. */
  decisions?: { apiKey: string; model: string; baseUrl: string };
  modelParserReasoningEffort: ModelReasoningEffort;
  /** Per-call LLM timeout in ms. Generous because vision calls are slow. */
  modelTimeoutMs: number;
  /** `aiPerMinute` is a fixed window per caller IP; `aiConcurrent` caps in-flight requests
   *  server-wide, since a slow storm costs as much as a fast one. 0 disables either. */
  rateLimit: { aiPerMinute: number; aiConcurrent: number };
  /** Trust X-Forwarded-For for rate-limit keying; set only behind a proxy. */
  trustProxy: boolean;
  webSession: WebSessionPolicy;
  ai: { enabled: boolean };
  /** Null when WORTHNOOK_TRANSCRIBE_API_KEY is unset; `/api/v1/ai/transcribe` then answers 503. */
  transcribe: TranscribeConfig | null;
  /** Null when WORTHNOOK_BACKUP_INTERVAL_HOURS=0. */
  backup: BackupSchedule | null;
}

/**
 * `trustedOrigins` are the only origins a browser may log in from or send a cookie-authenticated
 * write from. `secureCookies` is false only for a plain-http loopback origin (the dev server).
 */
export interface WebSessionPolicy {
  trustedOrigins: string[];
  secureCookies: boolean;
}

/**
 * WORTHNOOK_PUBLIC_URL must be https unless its host is loopback. Unset on a loopback bind, only
 * loopback origins are trusted. Unset on a reachable bind, browser login is refused because the
 * server cannot know which Host header to believe.
 */
export function webSessionPolicy(publicUrl: string | undefined, host: string, port: number): WebSessionPolicy {
  if (publicUrl === undefined) {
    if (!isLoopbackHost(host)) return { trustedOrigins: [], secureCookies: true };
    return {
      trustedOrigins: [`http://localhost:${port}`, `http://127.0.0.1:${port}`],
      secureCookies: false,
    };
  }
  let url: URL;
  try {
    url = new URL(publicUrl);
  } catch {
    throw new Error(`config: WORTHNOOK_PUBLIC_URL must be a URL, got "${publicUrl}"`);
  }
  if (url.username || url.password) throw new Error("config: WORTHNOOK_PUBLIC_URL must not contain credentials");
  if (url.protocol === "https:") return { trustedOrigins: [url.origin], secureCookies: true };
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) {
    return { trustedOrigins: [url.origin], secureCookies: false };
  }
  throw new Error("config: WORTHNOOK_PUBLIC_URL must use https unless its host is localhost or 127.0.0.1");
}

export interface TranscribeConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface BackupSchedule {
  dir: string;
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
  throw new Error(
    `config: ${name} must be one of ${MODEL_REASONING_EFFORTS.join(", ")}, got "${raw}"`,
  );
}

/**
 * GPT-5.6 reasoning request shapes differ by provider: OpenAI `reasoning_effort`, OpenRouter a
 * nested `reasoning` object, other compatible models the standard sampling options.
 */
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
// The most accurate cheap model in the parser evaluation (server/eval).
const DEFAULT_OPENROUTER_MODEL = "anthropic/claude-haiku-5.5";

function isOpenRouter(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).hostname === "openrouter.ai";
  } catch {
    throw new Error("config: WORTHNOOK_MODEL_BASE_URL is not a URL");
  }
}

// Operationally-critical scalars get a schema so a bad value fails at boot.
const criticalSchema = z.object({
  port: z.number().int().min(1).max(65535),
  currencyMinorDigits: z.number().int().min(0).max(6),
  modelTimeoutMs: z.number().int().min(1).max(300_000),
  host: z.string().min(1),
  dbPath: z.string().min(1),
  // One timer waits the whole interval, so the 32-bit timer limit applies; a week is the cap.
  backupIntervalHours: z.number().int().min(0).max(168),
  backupKeep: z.number().int().min(1),
});

export function loadConfig(): AppConfig {
  const dataDir = getEnv("WORTHNOOK_DATA_DIR", "../data");
  const dbPath = getEnv("WORTHNOOK_DB_PATH", `${dataDir}/worthnook.db`);
  let demo: AppConfig["demo"];
  if (getBooleanEnv("WORTHNOOK_DEMO_MODE", false)) {
    const username = getOptionalEnv("WORTHNOOK_DEMO_USERNAME");
    const password = getOptionalEnv("WORTHNOOK_DEMO_PASSWORD");
    if (!username || !password) {
      throw new Error("config: demo mode requires WORTHNOOK_DEMO_USERNAME and WORTHNOOK_DEMO_PASSWORD");
    }
    demo = { username, password };
  }

  const allowAmbientModelKeys = getBooleanEnv(
    "WORTHNOOK_ALLOW_AMBIENT_MODEL_KEYS",
    false,
  );
  // OPENROUTER_API_KEY / OPENAI_API_KEY count only when ambient keys are allowed; an explicit WORTHNOOK_MODEL_API_KEY wins.
  const ambientApiKey = allowAmbientModelKeys
    ? getFirstOptionalEnv("OPENROUTER_API_KEY", "OPENAI_API_KEY")
    : undefined;
  const realModelApiKey =
    getOptionalEnv("WORTHNOOK_MODEL_API_KEY") ?? ambientApiKey;
  const openRouterApiKey = allowAmbientModelKeys
    ? getOptionalEnv("OPENROUTER_API_KEY")
    : undefined;
  const openAiApiKey = allowAmbientModelKeys
    ? getOptionalEnv("OPENAI_API_KEY")
    : undefined;

  const modelBaseUrl =
    getFirstOptionalEnv(
      "WORTHNOOK_MODEL_BASE_URL",
      ...(allowAmbientModelKeys
        ? ["OPENROUTER_BASE_URL", "OPENAI_BASE_URL"]
        : []),
    ) ?? (openAiApiKey && !openRouterApiKey ? "https://api.openai.com/v1" : OPENROUTER_BASE_URL);
  // summarizeConfig prints this URL at boot, so credentials in it would leak into the log.
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(modelBaseUrl)) {
    throw new Error("config: WORTHNOOK_MODEL_BASE_URL must not contain credentials");
  }
  const explicitModelId = getFirstOptionalEnv("WORTHNOOK_MODEL_ID");
  // Only OpenRouter gets a default model; a guessed name on another provider fails on the first request instead of at boot.
  if (realModelApiKey && !explicitModelId && !isOpenRouter(modelBaseUrl)) {
    throw new Error("config: set WORTHNOOK_MODEL_ID, because only OpenRouter has a default model");
  }
  const modelId = explicitModelId ?? DEFAULT_OPENROUTER_MODEL;
  const transcribeApiKey = getOptionalEnv("WORTHNOOK_TRANSCRIBE_API_KEY");
  const transcribeBaseUrl = getEnv("WORTHNOOK_TRANSCRIBE_BASE_URL", "https://api.openai.com/v1");
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(transcribeBaseUrl)) {
    throw new Error("config: WORTHNOOK_TRANSCRIBE_BASE_URL must not contain credentials");
  }
  const transcribe: TranscribeConfig | null = transcribeApiKey
    ? { baseUrl: transcribeBaseUrl, model: getEnv("WORTHNOOK_TRANSCRIBE_MODEL", "gpt-transcribe"), apiKey: transcribeApiKey }
    : null;
  const port = getIntEnv("WORTHNOOK_PORT", 8787);
  const defaultCurrency = getEnv("WORTHNOOK_DEFAULT_CURRENCY", "INR").toUpperCase();
  const defaultCurrencyMinorDigits = currencyMinorDigits(defaultCurrency);
  const timezone = validatedTimezone(getEnv("WORTHNOOK_TIMEZONE", "Asia/Kolkata"));
  const modelTimeoutMs = getIntEnv("WORTHNOOK_MODEL_TIMEOUT_MS", 60_000);
  const modelParserReasoningEffort = getModelReasoningEffort(
    "WORTHNOOK_MODEL_PARSER_REASONING_EFFORT",
    "none",
  );
  const decisionsApiKey = getOptionalEnv("WORTHNOOK_DECISIONS_API_KEY");
  const host = getEnv("WORTHNOOK_HOST", "127.0.0.1");
  // A reachable server must not run open: the ledger and the paid model are one unauthenticated request away.
  const reachable = !isLoopbackHost(host);
  const requireAuth = getBooleanEnv("WORTHNOOK_REQUIRE_AUTH", reachable);
  const backupDir = getEnv("WORTHNOOK_BACKUP_DIR", `${dataDir}/backups`);
  const backupIntervalHours = getIntEnv("WORTHNOOK_BACKUP_INTERVAL_HOURS", 24);
  const backupKeep = getIntEnv("WORTHNOOK_BACKUP_KEEP", 14);
  const parsed = criticalSchema.safeParse({
    port,
    currencyMinorDigits: defaultCurrencyMinorDigits,
    modelTimeoutMs,
    host,
    dbPath,
    backupIntervalHours,
    backupKeep,
  });
  if (!parsed.success) {
    throw new Error(
      `config: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`,
    );
  }
  return {
    version: PACKAGE_VERSION,
    revision: getEnv("WORTHNOOK_BUILD_REVISION", "dev"),
    dataDir,
    dbPath,
    timezone,
    defaultCurrency,
    currencyMinorDigits: defaultCurrencyMinorDigits,
    host,
    port,
    requireAuth,
    demo,
    modelBaseUrl,
    modelId,
    modelApiKey: realModelApiKey,
    decisions: decisionsApiKey ? {
      apiKey: decisionsApiKey,
      baseUrl: getEnv("WORTHNOOK_DECISIONS_BASE_URL", "https://openrouter.ai/api/alpha"),
      model: getEnv("WORTHNOOK_DECISIONS_MODEL", "perplexity/pplx-decider-v1.1-27b-20261006"),
    } : undefined,
    modelParserReasoningEffort,
    modelTimeoutMs,
    rateLimit: {
      aiPerMinute: getIntEnv("WORTHNOOK_AI_RATE_PER_MIN", 30),
      aiConcurrent: getIntEnv("WORTHNOOK_AI_MAX_CONCURRENT", 4),
    },
    trustProxy: getBooleanEnv("WORTHNOOK_TRUST_PROXY", false),
    webSession: webSessionPolicy(getOptionalEnv("WORTHNOOK_PUBLIC_URL"), host, port),
    ai: { enabled: Boolean(realModelApiKey) },
    transcribe,
    backup:
      backupIntervalHours === 0
        ? null
        : { dir: backupDir, intervalHours: backupIntervalHours, keep: backupKeep },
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
    timezone: config.timezone,
    // Names an open server and whether anyone but this machine can reach it.
    auth: config.requireAuth
      ? "required (web login or x-api-key)"
      : isLoopbackHost(config.host)
        ? "OPEN (no login or key), loopback only"
        : `OPEN (no login or key), NETWORK-REACHABLE on ${config.host}`,
    webLogin: config.webSession.trustedOrigins.length > 0
      ? config.webSession.trustedOrigins
      : "OFF: set WORTHNOOK_PUBLIC_URL to the origin people open the web app at",
    ai: config.ai.enabled
      ? {
          enabled: true,
          modelHost: hostOnly(config.modelBaseUrl),
          model: config.modelId,
          parserReasoning: config.modelParserReasoningEffort,
          decisions: config.decisions ? config.decisions.model : "off",
        }
      : { enabled: false },
    transcribe: config.transcribe
      ? { enabled: true, host: hostOnly(config.transcribe.baseUrl), model: config.transcribe.model }
      : { enabled: false },
  };
}
