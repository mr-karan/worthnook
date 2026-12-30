// Same-origin /api/v1/* transport. Auth is the HttpOnly session cookie, so script never holds a credential.

import { fullDate } from "./dates";
import { setReachable } from "./reach";

export const UNAUTHORIZED_EVENT = "worthnook:unauthorized";

export class ApiError extends Error {
  status: number;
  /** Decoded JSON error body; a card-payment convert 409 carries `candidates` here. */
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
  [/^startDate must be on or before endDate$/, () => "Choose an end date on or after the start date."],
  [/^must be on or before (\d{4}-\d{2}-\d{2})$/, (m) => `Use a date on or before ${fullDate(m[1]!)}.`],
  [/^must be on or after (\d{4}-\d{2}-\d{2})$/, (m) => `Use a date on or after ${fullDate(m[1]!)}.`],
  [/^must be a valid YYYY-MM-DD date$/, () => "This date does not exist."],
];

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

/** Per-field messages plus one form sentence; the server's raw validator text is never shown. */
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
  const error = new ApiError(detail || `Request failed (${res.status})`, res.status, body);
  // The server's own text names request keys and row IDs, for programs. A person gets the sentence alone.
  const issues = [...new Set(validationIssues(error).map((issue) => issue.message))];
  if (issues.length > 0) error.message = issues.join(" ");
  else if (detail === "startDate must be on or before endDate") error.message = "Choose an end date on or after the start date.";
  else if (body?.code === "projection_invalid" && ROW_PATH.test(detail)) error.message = brokenRuleText(detail);
  return error;
}

const ROW_PATH = /^(categories|budgets|category_targets|accounts|transactions|transfer|recurrences|payee_categories)[/ ]/;

function brokenRuleText(reason: string): string {
  if (/categoryId references missing/.test(reason)) return "That category was deleted. Choose another.";
  if (/ccountId references missing/.test(reason)) return "That account was deleted. Choose another.";
  return "This change does not fit the rest of your ledger, so it was not saved. Check the dates and amounts.";
}

// A phone that lost its way home gets no refusal, only silence.
const READ_TIMEOUT_MS = 20_000;

/**
 * Sends a request and reads its answer, both within the timeout if there is one.
 * A network error can also mean the reply was lost after a successful write.
 */
async function exchange<T>(path: string, init: RequestInit, read: (res: Response) => Promise<T>, timeout?: number): Promise<T> {
  const method = init.method ?? "GET";
  const headers = new Headers(init.headers);
  if (typeof init.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  // By hand, because AbortSignal.any needs Safari 17.4 and every read comes through here.
  const limit = new AbortController();
  const stop = () => limit.abort();
  let late = false;
  const timer = timeout === undefined ? undefined : setTimeout(() => { late = true; stop(); }, timeout);
  if (init.signal?.aborted) stop();
  init.signal?.addEventListener("abort", stop);
  const unreachable = () => {
    setReachable(false);
    return new ApiError(method === "GET" ? "Could not reach the server. Try again." : "Can’t reach the server, so this may not have been saved. When it is back, check before you try again.", 0);
  };
  try {
    let res: Response;
    try {
      res = await fetch(path, { cache: "no-cache", ...init, signal: timeout === undefined ? init.signal : limit.signal, headers, credentials: "same-origin" });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw unreachable();
    }
    if (res.status === 401) {
      // Auth forms have their own errors. A protected Settings read still ends the session.
      const protectedRead = method === "GET" && path !== "/api/v1/auth/status" && !path.startsWith("/api/v1/auth/invites/");
      if (!path.startsWith("/api/v1/auth/") || protectedRead) {
        window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
        throw new ApiError("Your session ended. Log in again.", 401);
      }
    }
    if (!res.ok) {
      const error = await errorFrom(res);
      if (late) throw unreachable();
      setReachable(res.status < 502 || error.details !== null);
      throw error;
    }
    let value: T;
    try {
      value = await read(res);
    } catch (error) {
      if (late) throw unreachable();
      if (init.signal?.aborted) throw error;
      throw new ApiError("The server's response was incomplete. Check before trying again.", 0);
    }
    setReachable(true);
    return value;
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", stop);
  }
}

/** For an answer that is read as it arrives, so it has no time limit. */
export const send = (path: string, init: RequestInit = {}): Promise<Response> => exchange(path, init, (res) => Promise.resolve(res));

const request = <T>(path: string, init: RequestInit = {}, timeout = init.method === undefined ? READ_TIMEOUT_MS : undefined): Promise<T> =>
  exchange(path, init, (res) => res.json() as Promise<T>, timeout);

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal }),
  post: <T>(path: string, body: unknown = {}, timeout?: number) => request<T>(path, { method: "POST", body: JSON.stringify(body) }, timeout),
  postForm: <T>(path: string, body: FormData, signal?: AbortSignal) => request<T>(path, { method: "POST", body, signal }),
  patch: <T>(path: string, body: unknown) => request<T>(path, { method: "PATCH", body: JSON.stringify(body) }),
  put: <T>(path: string, body: unknown) => request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
  del: <T>(path: string) => request<T>(path, { method: "DELETE" }),
};
