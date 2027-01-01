import type { Context } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { DomainError } from "../errors.ts";
import { NAME_MAX_CHARS, TAG_MAX_CHARS, TAGS_MAX, TEXT_MAX_CHARS } from "../limits.ts";
import { dayDiff, EARLIEST_TRANSACTION_DATE, isBudgetMonth, isValidYmd, latestTransactionDate } from "../time.ts";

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

export function createdJson<T extends object>(c: Context, location: string, body: T) {
  return c.json(body, 201, { Location: location });
}

export const monthField = z.string().refine(isBudgetMonth, "month must be a valid YYYY-MM month from 0003-01 through 9999-10").describe("Budget month, YYYY-MM");
export const ymdField = z.string().refine(isValidYmd, "must be a valid YYYY-MM-DD date").describe("Calendar date, YYYY-MM-DD");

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
});

export function list(values: string | string[] | undefined) {
  return typeof values === "string" ? [values] : values;
}

export const nameField = z.string().normalize("NFC").trim().min(1).max(NAME_MAX_CHARS);
/** One spelling: composed letters and single spaces. Upper and lower case are matched against the ledger's tags on save. */
export const tagField = z.string().normalize("NFC").trim().overwrite(value => value.replace(/\s+/gu, " ")).min(1).max(TAG_MAX_CHARS);
export const tagsField = z.array(tagField).max(TAGS_MAX);
/** To about a metre, which is finer than a phone knows. */
const degrees = (limit: number) => z.number().min(-limit).max(limit).overwrite(value => Math.round(value * 1e5) / 1e5);
export const locationField = z.strictObject({
  lat: degrees(90),
  lng: degrees(180),
  name: z.string().normalize("NFC").trim().min(1).max(NAME_MAX_CHARS).nullable().default(null).describe("The neighbourhood or street"),
});
export const textField = z.string().normalize("NFC").max(TEXT_MAX_CHARS);
export const moneyField = z.number().int().safe();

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

export function reportDate(value: string | undefined, name: string): string {
  if (!isValidYmd(value)) throw new DomainError(`${name} must be a valid YYYY-MM-DD date`, 400, "invalid_period");
  return value;
}
