// Same-origin /api/v1/* transport. Auth is the HttpOnly session cookie, so script never holds a credential.

import {
  getBrowserSnapshotCache,
  purgeOfflineSnapshots,
  type OfflineSnapshotCache,
} from "@/offline/snapshots";
import type { User } from "@/lib/types";

export const UNAUTHORIZED_EVENT = "worthnook:unauthorized";
export const OFFLINE_SNAPSHOT_EVENT = "worthnook:offline-snapshot";
export const ONLINE_GET_EVENT = "worthnook:online-get";

export interface OfflineSnapshotEventDetail {
  fetchedAt: number;
}

/** Key for this browser's offline snapshots: random, made at the first cached
 * read after login and deleted at logout. Not a server credential. */
const SNAPSHOT_KEY_STORAGE = "worthnook_snapshot_key";

function readSnapshotKey(): string | null {
  try {
    return localStorage.getItem(SNAPSHOT_KEY_STORAGE);
  } catch {
    return null;
  }
}

export function ensureSnapshotKey(): string {
  const existing = readSnapshotKey();
  if (existing) return existing;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = btoa(String.fromCharCode(...bytes));
  localStorage.setItem(SNAPSHOT_KEY_STORAGE, key);
  return key;
}

export function forgetSnapshots(): void {
  try {
    localStorage.removeItem(SNAPSHOT_KEY_STORAGE);
  } catch {
    // No storage, no key to delete.
  }
  void purgeOfflineSnapshots();
}

export class ApiError extends Error {
  status: number;
  /** The decoded JSON error body, when the server sent one. A 409 from the
   *  card-payment convert carries `candidates` here. */
  details: Record<string, unknown> | null;
  constructor(message: string, status: number, details: Record<string, unknown> | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

/** One field the server refused, with a sentence a person can act on. */
export interface FieldIssue {
  /** The request key, dotted for a nested one, such as `name`. */
  path: string;
  message: string;
}

// Zod's default wording names types and operators; a person needs the limit in words.
const ISSUE_SENTENCES: ReadonlyArray<[RegExp, (match: RegExpExecArray) => string]> = [
  [/^Too big: expected string to have <=(\d+) characters?/, (m) => `Use ${m[1]} characters or fewer.`],
  [/^Too small: expected string to have >=1 characters?/, () => "Enter a value."],
  [/^Too small: expected string to have >=(\d+) characters?/, (m) => `Use ${m[1]} characters or more.`],
  [/^Too big: expected number/, () => "This number is too large."],
  [/^Too small: expected number/, () => "This number is too small."],
  [/^must be on or before (\d{4}-\d{2}-\d{2})$/, (m) => `Use a date on or before ${spokenDate(m[1])}.`],
  [/^must be on or after (\d{4}-\d{2}-\d{2})$/, (m) => `Use a date on or after ${spokenDate(m[1])}.`],
  [/^must be a valid YYYY-MM-DD date$/, () => "Use a real date as YYYY-MM-DD."],
];

/** "21 Oct 2027" for a YYYY-MM-DD date, in UTC so the civil date never shifts. */
function spokenDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function issueSentence(message: string): string {
  for (const [pattern, sentence] of ISSUE_SENTENCES) {
    const match = pattern.exec(message);
    if (match) return sentence(match);
  }
  // A message the server already wrote as a sentence is kept; a validator fragment is not.
  if (/^[A-Z][^:]*\.$/.test(message)) return message;
  // A plain rule the server wrote ("must be at most 5") is kept as a sentence.
  if (/^[a-z][^:"|<>=]*$/.test(message)) return `${message[0].toUpperCase()}${message.slice(1)}.`;
  return "This value is not valid.";
}

/** The fields a 400 `validation_failed` names, in plain words; empty for any other error. */
export function validationIssues(error: unknown): FieldIssue[] {
  if (!(error instanceof ApiError) || error.details?.code !== "validation_failed") return [];
  const issues = error.details.issues;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue: unknown) => {
    if (typeof issue !== "object" || issue === null) return [];
    const { path, message } = issue as Record<string, unknown>;
    return typeof path === "string" && typeof message === "string"
      ? [{ path, message: issueSentence(message) }]
      : [];
  });
}

/**
 * Split a refused write into the messages a form shows on its own fields and
 * one sentence for the rest. The server's raw validator text is never shown.
 */
export function formErrors<F extends string>(
  error: unknown,
  fields: Readonly<Record<string, F>>,
  fallback: string,
): { fields: Partial<Record<F, string>>; form: string | null } {
  const refused = error instanceof ApiError && error.details?.code === "validation_failed";
  if (!refused) return { fields: {}, form: error instanceof Error && error.message ? error.message : fallback };
  const issues = validationIssues(error);
  const placed: Partial<Record<F, string>> = {};
  let unplaced = false;
  for (const issue of issues) {
    const field = fields[issue.path];
    if (field === undefined) unplaced = true;
    else placed[field] ??= issue.message;
  }
  const placedAny = Object.keys(placed).length > 0;
  return { fields: placed, form: unplaced || !placedAny ? "Some values are not valid. Check them and try again." : null };
}

async function errorFrom(res: Response): Promise<ApiError> {
  let detail = "";
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown> | null;
    detail = typeof body?.error === "string" ? body.error : "";
  } catch {
    /* non-JSON error body */
  }
  return new ApiError(detail || `Request failed (${res.status})`, res.status, body);
}

/** Throws ApiError for a 401 (also dispatching UNAUTHORIZED_EVENT) or any other
    non-OK status, reading the server's `error` detail when present. */
async function assertOk(res: Response, emit: (type: string) => void): Promise<void> {
  if (res.status === 401) {
    emit(UNAUTHORIZED_EVENT);
    throw new ApiError("Your session ended. Log in again.", 401);
  }
  if (!res.ok) throw await errorFrom(res);
}

function dispatchBrowserEvent(type: string, detail?: OfflineSnapshotEventDetail): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(type, detail === undefined ? undefined : { detail }));
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function offlineError(method: string): ApiError {
  if (method === "GET") return new ApiError("Offline. Reconnect to load data.", 0);
  return new ApiError("Offline. Nothing was saved. Reconnect and try again.", 0);
}

export interface ApiClientOptions {
  fetch?: typeof fetch;
  snapshotCache?: OfflineSnapshotCache;
  snapshotKey?: { read: () => string | null; ensure: () => string };
  dispatchEvent?: (type: string, detail?: OfflineSnapshotEventDetail) => void;
}

function snapshotEligible(path: string): boolean {
  const url = new URL(path, "https://worthnook.invalid");
  return url.pathname === "/api/v1/accounts" ||
    (url.pathname === "/api/v1/overview" && !url.searchParams.has("asOf")) ||
    url.pathname === "/api/v1/budget/plan" ||
    (url.pathname === "/api/v1/transactions/search" &&
      !url.searchParams.has("cursor") && url.searchParams.get("totals") === "register");
}

function createApiClient(options: ApiClientOptions = {}) {
  const fetcher = options.fetch ?? fetch;
  const snapshotKey = options.snapshotKey ?? { read: readSnapshotKey, ensure: ensureSnapshotKey };
  const snapshots = options.snapshotCache ?? getBrowserSnapshotCache();
  const emit = options.dispatchEvent ?? dispatchBrowserEvent;

  const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const method = init.method ?? "GET";
    const cache = method === "GET" && snapshotEligible(path) ? snapshots : undefined;
    const headers = new Headers(init.headers);
    // A FormData body sets its own multipart boundary.
    if (typeof init.body === "string" && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    let res: Response;
    try {
      res = await fetcher(path, { ...init, headers, credentials: "same-origin" });
    } catch (error) {
      // Only a rejected fetch is a network failure; HTTP errors and bad JSON never expose older data.
      if (isAbortError(error)) throw error;
      const key = snapshotKey.read();
      if (cache && key) {
        try {
          const cached = await cache.read<T>({ key, path });
          if (cached) {
            emit(OFFLINE_SNAPSHOT_EVENT, { fetchedAt: cached.fetchedAt });
            return cached.value;
          }
        } catch {
          // An unavailable cache remains a normal offline miss.
        }
      }
      throw offlineError(method);
    }

    await assertOk(res, emit);
    let value: T;
    try {
      value = (res.status === 204 ? null : await res.json()) as T;
    } catch (error) {
      if (method === "GET") throw error;
      throw new ApiError("The server's response was incomplete. The change may or may not have been saved. Check before trying again.", 0);
    }
    if (cache && res.status !== 204) {
      // Caching never fails a fresh response.
      void Promise.resolve()
        .then(() => cache.replace({ key: snapshotKey.ensure(), path }, value))
        .catch(() => {
          /* unavailable/denied browser storage is a cache miss */
        });
      emit(ONLINE_GET_EVENT);
    }
    return value;
  };

  return {
    get: <T>(path: string) => request<T>(path, { method: "GET" }),
    post: <T>(path: string, body: unknown) =>
      request<T>(path, { method: "POST", body: JSON.stringify(body) }),
    patch: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
      request<T>(path, { method: "PATCH", body: JSON.stringify(body), headers }),
    put: <T>(path: string, body: unknown, headers?: Record<string, string>) =>
      request<T>(path, { method: "PUT", body: JSON.stringify(body), headers }),
    del: <T>(path: string) => request<T>(path, { method: "DELETE" }),
    upload: <T>(path: string, form: FormData) => request<T>(path, { method: "POST", body: form }),
    /** A file download: the same auth and error handling, never the snapshot cache. */
    download: async (path: string): Promise<{ blob: Blob; filename: string | null }> => {
      let res: Response;
      try {
        res = await fetcher(path, { credentials: "same-origin" });
      } catch (error) {
        if (isAbortError(error)) throw error;
        throw offlineError("GET");
      }
      await assertOk(res, emit);
      const filename = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? null;
      return { blob: await res.blob(), filename };
    },
  };
}

export { createApiClient };
export const api = createApiClient();

export interface AuthStatus {
  loginEnabled: boolean;
  setupRequired: boolean;
  demo?: { username: string; password: string };
}

/** The login calls. They never dispatch UNAUTHORIZED_EVENT: a refused login is the login form's error. */
export const authApi = {
  async status(): Promise<AuthStatus> {
    const res = await fetchOrOffline("/api/v1/auth/status", { credentials: "same-origin" });
    if (!res.ok) throw await errorFrom(res);
    const status: unknown = await res.json();
    if (typeof status !== "object" || status === null || !("loginEnabled" in status) || typeof status.loginEnabled !== "boolean"
      || !("setupRequired" in status) || typeof status.setupRequired !== "boolean") {
      throw new Error("Invalid login status from the server.");
    }
    const flags = { loginEnabled: status.loginEnabled, setupRequired: status.setupRequired };
    if (!("demo" in status)) return flags;
    const demo = status.demo;
    if (typeof demo !== "object" || demo === null || !("username" in demo) || typeof demo.username !== "string" || !("password" in demo) || typeof demo.password !== "string") {
      throw new Error("Invalid demo login from the server.");
    }
    return { ...flags, demo: { username: demo.username, password: demo.password } };
  },
  async session(): Promise<User | null> {
    const res = await fetchOrOffline("/api/v1/users/me", { credentials: "same-origin" });
    if (res.status === 401) return null;
    if (!res.ok) throw await errorFrom(res);
    return ((await res.json()) as { user: User }).user;
  },
  async login(username: string, password: string): Promise<User> {
    const res = await fetchOrOffline("/api/v1/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) throw await errorFrom(res);
    return ((await res.json()) as { user: User }).user;
  },
  async loginToConnect(username: string, password: string, oauthQuery: string): Promise<string> {
    const res = await fetchOrOffline("/api/v1/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password, oauthQuery }),
    });
    if (!res.ok) throw await errorFrom(res);
    return ((await res.json()) as { next: string }).next;
  },
  async setup(body: { username: string; name: string; password: string }): Promise<User> {
    const res = await fetchOrOffline("/api/v1/auth/setup", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw await errorFrom(res);
    try {
      return ((await res.json()) as { user: User }).user;
    } catch {
      throw new ApiError("The server's response was incomplete. Setup may or may not have finished. Check the status before trying again.", 0);
    }
  },
  async logout(): Promise<void> {
    const res = await fetchOrOffline("/api/v1/auth/logout", { method: "POST", credentials: "same-origin" });
    if (!res.ok) throw await errorFrom(res);
  },
  async logoutEverywhere(): Promise<void> {
    const res = await fetchOrOffline("/api/v1/auth/logout-everywhere", { method: "POST", credentials: "same-origin" });
    if (!res.ok && res.status !== 401) throw await errorFrom(res);
  },
};

async function fetchOrOffline(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError("Could not reach the server. Try again.", 0);
  }
}
