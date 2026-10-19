import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

/** A client-actionable failure throws a DomainError subclass; an invariant violation stays a plain Error and a generic 500, since its message is not safe to return. */
export type DomainErrorStatus = 400 | 403 | 404 | 408 | 409 | 413 | 415 | 422 | 503;

export class DomainError<Code extends string = string> extends Error {
  constructor(
    message: string,
    readonly status: DomainErrorStatus,
    readonly code: Code,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** `error` is a human sentence and `code` a stable machine token; other route fields (`issues`, `head`) stay alongside. */
export interface ErrorBody {
  error: string;
  code: string;
  [detail: string]: unknown;
}

const MACHINE_CODE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

export function isMachineCode(value: string): boolean {
  return MACHINE_CODE.test(value);
}

/** Human messages for routes that put the machine code in `error`; the phone and CLI key off these codes. */
const CODE_MESSAGES: Record<string, string> = {
  unsupported_currency: "This currency is not supported.",
};

const STATUS_CODES: Record<number, { code: string; message: string }> = {
  400: { code: "bad_request", message: "The request was invalid." },
  401: { code: "unauthorized", message: "Unauthorized." },
  403: { code: "forbidden", message: "Forbidden." },
  404: { code: "not_found", message: "Not found." },
  408: { code: "request_timeout", message: "The request timed out." },
  409: { code: "conflict", message: "The request conflicts with the current state." },
  410: { code: "gone", message: "This resource is no longer available." },
  413: { code: "payload_too_large", message: "The request body is too large." },
  422: { code: "unprocessable", message: "The request could not be processed." },
  429: { code: "rate_limited", message: "Too many requests. Try again shortly." },
  500: { code: "internal_error", message: "Internal server error." },
  502: { code: "bad_gateway", message: "An upstream service failed." },
  503: { code: "unavailable", message: "The service is temporarily unavailable." },
};

function statusFallback(status: number): { code: string; message: string } {
  return STATUS_CODES[status] ?? { code: `http_${status}`, message: `Request failed with HTTP ${status}.` };
}

/** Accepts `{error: sentence}`, `{error: machine_code, ...details}` and bodies with no `error`. */
export function normalizeErrorBody(status: number, body: unknown): ErrorBody {
  const fallback = statusFallback(status);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: fallback.message, code: fallback.code };
  }
  const { error, code, ...rest } = body as Record<string, unknown>;
  const explicitCode = typeof code === "string" && code ? code : undefined;
  const prose = [rest.message, rest.reason].find(
    (v): v is string => typeof v === "string" && v.trim().length > 0 && !isMachineCode(v),
  );

  if (typeof error === "string" && error && isMachineCode(error)) {
    return {
      ...rest,
      error: prose ?? CODE_MESSAGES[error] ?? fallback.message,
      code: explicitCode ?? error,
    };
  }
  const message = typeof error === "string" && error.trim() ? error : prose ?? fallback.message;
  return { ...rest, error: message, code: explicitCode ?? fallback.code };
}

function codeForStatus(status: number): string {
  return statusFallback(status).code;
}

/** A handler that can throw throws a DomainError instead, which app.onError sends through the same shape. */
export function jsonError(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  error: string,
  details: Record<string, unknown> = {},
) {
  return c.json({ ...details, error, code }, status);
}

export function outcomeError(
  c: Context,
  outcome: { status: ContentfulStatusCode; error: string },
  details: Record<string, unknown> = {},
) {
  return jsonError(c, outcome.status, codeForStatus(outcome.status), outcome.error, details);
}
