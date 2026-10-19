import type { Context } from "hono";
import { eq } from "drizzle-orm";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import type { Db } from "../db/index.ts";
import { accounts } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { NAME_MAX_CHARS, TEXT_MAX_CHARS } from "../limits.ts";
import { dayDiff, EARLIEST_TRANSACTION_DATE, isValidYm, isValidYmd, latestTransactionDate } from "../time.ts";

export interface RouteError {
  description: string;
  codes: readonly string[];
  fields?: z.ZodRawShape;
}

export interface RouteContract {
  /** One line for the reference. Without it the document derives one from the path. */
  summary?: string;
  description?: string;
  deprecated?: boolean;
  body?: z.ZodType;
  bodyMediaType?: "multipart/form-data";
  /** The raw HTTP query values, before a route's domain validation. */
  query?: z.ZodObject<z.ZodRawShape>;
  requestHeaders?: Record<string, { description: string; schema: z.ZodType; required?: boolean }>;
  responseHeaders?: Record<number, Record<string, { description: string; schema: z.ZodType }>>;
  responses?: Record<number, z.ZodType>;
  errors?: Record<number, RouteError>;
  responseMediaType?: "text/csv" | "text/event-stream";
  optionalBody?: boolean;
}

const contracts = new Map<string, RouteContract>();

export function registerContracts(prefix: string, routes: Record<string, RouteContract>): void {
  for (const [operation, contract] of Object.entries(routes)) {
    const [method, suffix] = operation.split(" ", 2);
    const path = `${prefix}${suffix === "/" ? "" : suffix}`;
    contracts.set(`${method} ${path}`, contract);
  }
}

export function routeContract(method: string, path: string): RouteContract | undefined {
  return contracts.get(`${method} ${path.replace(/\/$/, "").replace(/\{([^}]+)\}/g, ":$1")}`);
}

export function createdJson<T extends object>(c: Context, location: string, body: T) {
  return c.json(body, 201, { Location: location });
}

/** Reject malformed JSON without mistaking it for an omitted optional body. */
export async function readJson(c: Context<AppEnv>, optional = false): Promise<unknown> {
  const text = await c.req.text();
  if (optional && text.trim() === "") return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new DomainError("The request body is not valid JSON.", 400, "invalid_json");
  }
}

export const monthField = z.string().refine(isValidYm, "month must be a valid YYYY-MM month")
  .meta({ type: "string", pattern: "^(?!0000)\\d{4}-(0[1-9]|1[0-2])$", description: "A real YYYY-MM month." });

export const ymdField = z.string().refine(isValidYmd, "must be a valid YYYY-MM-DD date")
  .meta({ type: "string", format: "date", description: "A real YYYY-MM-DD calendar date." });

/** The date a row is booked on: a real date from 1900-01-01 to about a year after today. */
export const transactionDateField = z.string().superRefine((value, ctx) => {
  if (!isValidYmd(value)) {
    ctx.addIssue({ code: "custom", message: "must be a valid YYYY-MM-DD date" });
  } else if (value < EARLIEST_TRANSACTION_DATE) {
    ctx.addIssue({ code: "custom", message: `must be on or after ${EARLIEST_TRANSACTION_DATE}` });
  } else {
    const latest = latestTransactionDate();
    if (value > latest) ctx.addIssue({ code: "custom", message: `must be on or before ${latest}` });
  }
}).meta({ type: "string", format: "date",
  description: `A real YYYY-MM-DD calendar date, from ${EARLIEST_TRANSACTION_DATE} to about a year after today.` });

const MAX_REPORT_WINDOW_DAYS = 731;

/** Keep date-window endpoints bounded before they materialise daily rows. */
export function assertDateWindow(startDate: string, endDate: string): void {
  if (startDate > endDate) {
    throw new DomainError("startDate must be on or before endDate", 400, "invalid_period");
  }
  if (dayDiff(endDate, startDate) >= MAX_REPORT_WINDOW_DAYS) {
    throw new DomainError(`The window must be at most ${MAX_REPORT_WINDOW_DAYS} days`, 400, "invalid_period");
  }
}

// Query values arrive as strings; these attach the wire shape the OpenAPI document publishes.

export function queryParam(description: string, wire: Record<string, unknown> = { type: "string" }) {
  return z.string().optional().meta({ description, ...wire });
}

/** A key a client repeats (`?tagId=a&tagId=b`); the handler reads every value itself. */
export function repeatedParam(description: string, values?: readonly string[]) {
  return queryParam(description, { type: "array", items: values ? { type: "string", enum: [...values] } : { type: "string" } });
}

/** `true` or `false`; anything else is a 400 naming the key, never a silently ignored filter. */
export function booleanParam(description: string) {
  return z.string().refine((value) => value === "true" || value === "false", "must be true or false").optional()
    .meta({ description, type: "boolean" });
}

export function dateParam(description: string) {
  return z.string().refine(isValidYmd, "must be a valid YYYY-MM-DD date").optional()
    .meta({ description, type: "string", format: "date" });
}

// The command layer validates payloads separately, so the Zod fields here only bound direct REST callers.

export const nameField = z.string().min(1).max(NAME_MAX_CHARS);

/** An annotation: unsigned minor units of `originalCurrency`, never added to a total. */
export const originalAmountField = z.number().int().positive().safe();
export const originalCurrencyField = z.string().regex(/^[A-Z]{3}$/, "an uppercase ISO 4217 code such as USD");

export const textField = z.string().max(TEXT_MAX_CHARS);

export function reportDate(value: string | undefined, name: string): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new DomainError(`${name} must be YYYY-MM-DD`, 400, "invalid_period");
  if (!isValidYmd(value)) throw new DomainError(`${name} must be a valid YYYY-MM-DD date`, 400, "invalid_period");
  return value;
}

/** `force` is a command flag, not a column: strip it so every other unknown key still fails strict parsing. */
export function withoutForce(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const { force: _force, ...rest } = raw as Record<string, unknown>;
  return rest;
}

/** `?force=true`, or `force: true` in a body whose schema does not declare it (Zod would strip it). */
export function forceFlag(queryValue: string | undefined, bodyForce: unknown): boolean {
  if (queryValue === "true") return true;
  if (bodyForce === true) return true;
  if (bodyForce != null && typeof bodyForce === "object") {
    return (bodyForce as { force?: unknown }).force === true;
  }
  return false;
}

export function accountExists(db: Db, id: string): boolean {
  return db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, id)).get() !== undefined;
}
