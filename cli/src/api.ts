import type { CliConfig } from "./config.ts";

const API_PREFIX = "/api/v1";
const REQUEST_TIMEOUT_MS = 30_000;

/** `status` is 0 when no response arrived. `code` may be the CLI's `unreachable` or `outcome_unknown`. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | undefined,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface RequestOptions {
  method?: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** Mark only calls that can change ledger state; other POSTs are read-only. */
  ledgerWrite?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function apiRequest<T = unknown>(
  config: CliConfig,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const server = normalizeServerUrl(config.server);
  const url = new URL(server + API_PREFIX + path);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }

  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  if (config.apiKey) headers["x-api-key"] = config.apiKey;
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const init: RequestInit = { method, headers, signal };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }

  // Only a ledger write can have an unknown outcome, so only it gets outcome_unknown.
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, init);
    text = await response.text();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    const reason = signal.aborted
      ? `No response from ${server} within ${REQUEST_TIMEOUT_MS}ms.`
      : `Could not reach ${server}: ${detail}`;
    if (options.ledgerWrite !== true) {
      throw new ApiError(reason, 0, "unreachable");
    }
    const attempted = isRecord(options.body) && typeof options.body.id === "string"
      ? { transactionId: options.body.id }
      : {};
    throw new ApiError(
      `${reason} The write may have committed. Read its state before retrying.`,
      0,
      "outcome_unknown",
      attempted,
    );
  }

  let parsed: unknown = undefined;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!response.ok) {
    if (isRecord(parsed)) {
      const { error, code, ...details } = parsed;
      throw new ApiError(
        typeof error === "string" ? error : `HTTP ${response.status}`,
        response.status,
        typeof code === "string" ? code : undefined,
        details,
      );
    }
    throw new ApiError(`HTTP ${response.status}`, response.status, undefined);
  }

  return parsed as T;
}

export function actionHint(error: ApiError): string | undefined {
  if (error.status === 400 && error.message.includes("acts as no user")) {
    return "This open server got no API key, so the request acts as no user and cannot sign a write. Create your own key under Settings > API keys, save it in a private file outside any Git checkout with permissions 0600, and pass --api-key-file PATH.";
  }
  if (error.status === 401) {
    return "Create a key under Settings > API keys in the web app, save it in a private file outside any Git checkout with permissions 0600, and pass --api-key-file PATH.";
  }
  return undefined;
}

/** Accept either a host root or a URL already ending in /api/v1. */
export function normalizeServerUrl(input: string): string {
  const url = new URL(input.trim());
  if (!/^https?:$/.test(url.protocol)) {
    throw new ApiError("Server URL must use http or https.", 0, "invalid_server_url");
  }
  if (url.username || url.password) {
    throw new ApiError("Server URL must not contain credentials.", 0, "invalid_server_url");
  }
  url.search = "";
  url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
  return url.toString().replace(/\/$/, "");
}

/** The household settings every money command needs before it runs. */
export interface Household {
  currencyCode: string;
  minorDigits: number;
  timezone: string;
}

export async function loadHousehold(config: CliConfig): Promise<Household> {
  const response = await apiRequest<{ currencyCode?: unknown; minorDigits?: unknown; timezone?: unknown }>(config, "/users");
  if (typeof response.currencyCode !== "string" || !/^[A-Za-z]{3}$/.test(response.currencyCode)) {
    throw new ApiError("Server did not publish a valid household currency.", 0, "invalid_household");
  }
  if (!Number.isInteger(response.minorDigits) || Number(response.minorDigits) < 0) {
    throw new ApiError("Server did not publish valid currency precision.", 0, "invalid_household");
  }
  if (typeof response.timezone !== "string" || !isTimezone(response.timezone)) {
    throw new ApiError("Server did not publish a valid household timezone.", 0, "invalid_household");
  }
  return {
    currencyCode: response.currencyCode.toUpperCase(),
    minorDigits: Number(response.minorDigits),
    timezone: response.timezone,
  };
}

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
