const PREFIX = "/api/v1";
export const ORIGIN = "mcp";

export interface Config { server: string; apiKey?: string }
export type Query = Record<string, string | number | boolean | null | undefined | readonly string[]>;
export interface RequestOptions { method?: "GET" | "POST" | "PATCH" | "PUT"; query?: Query; body?: unknown; headers?: Record<string, string> }
export type Request = <T = unknown>(path: string, options?: RequestOptions) => Promise<T>;

/** How a request failed. `body` and `cause` echo server or transport text, so they are untrusted. */
export type Failure =
  | { kind: "refused"; status: number; body: unknown }
  | { kind: "unreachable"; cause: string }
  | { kind: "outcome_unknown"; cause: string };

export class ApiError extends Error {
  constructor(message: string, readonly failure: Failure) { super(message); }
}

// The command flag must be absent even when supplied inside untrusted nested arguments.
export function withoutForce(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutForce);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "force").map(([key, item]) => [key, withoutForce(item)]));
  }
  return value;
}

/** Bun's `typeof fetch` also demands `preconnect`, which a stub lacks. */
export type Fetcher = (url: URL, init: RequestInit) => Promise<Response>;

export function makeRequest(config: Config, fetcher: Fetcher = fetch): Request {
  return async <T>(path: string, options: RequestOptions = {}): Promise<T> => {
    const url = new URL(config.server + PREFIX + path);
    const query = withoutForce(options.query ?? {}) as Query;
    for (const [key, value] of Object.entries(query)) {
      if (Array.isArray(value)) for (const item of value) url.searchParams.append(key, String(item));
      else if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = { ...options.headers };
    if (config.apiKey) headers["x-api-key"] = config.apiKey;
    const init: RequestInit = { method: options.method ?? "GET", headers, signal: AbortSignal.timeout(30_000) };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(withoutForce(options.body));
    }
    let response: Response;
    let text: string;
    try {
      response = await fetcher(url, init);
      text = await response.text();
    } catch (error) {
      // A write can commit and still lose its reply, so only a read failure means nothing happened.
      const cause = error instanceof Error ? error.message : String(error);
      if (init.method === "GET") throw new ApiError(`Could not reach Worthnook: ${cause}`, { kind: "unreachable", cause });
      throw new ApiError(`No response to ${init.method} ${path}: ${cause}`, { kind: "outcome_unknown", cause });
    }
    let result: unknown;
    try { result = text ? JSON.parse(text) : null; }
    catch { result = text; }
    if (!response.ok) {
      const detail = result && typeof result === "object" && "error" in result ? String(result.error) : `HTTP ${response.status}`;
      throw new ApiError(detail, { kind: "refused", status: response.status, body: result });
    }
    return result as T;
  };
}

