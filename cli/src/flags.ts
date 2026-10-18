// Strict parsing: a mistyped flag is an error, never silently ignored.

import { parseArgs } from "node:util";

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** Thrown to print help and exit 0. Not a failure. */
export class ShowHelp extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShowHelp";
  }
}

export type FlagType = "string" | "boolean";

export interface FlagSpec {
  type: FlagType;
  short?: string;
  default?: string | boolean;
}

export type FlagValues = Record<string, string | boolean | string[] | undefined>;

export interface ParsedArgs {
  values: FlagValues;
  positionals: string[];
}

export const HELP_FLAG: FlagSpec = { type: "boolean", short: "h" };

export function parseFlags(args: string[], specs: Record<string, FlagSpec>): ParsedArgs {
  try {
    const { values, positionals } = parseArgs({
      args,
      options: specs as NonNullable<Parameters<typeof parseArgs>[0]>["options"],
      strict: true,
      allowPositionals: true,
    });
    return { values: values as FlagValues, positionals };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new UsageError(message);
  }
}

export function noPositionals(parsed: ParsedArgs, usage: string): void {
  const extra = parsed.positionals[0];
  if (extra !== undefined) {
    throw new UsageError(`Unexpected argument "${extra}". ${usage}`);
  }
}

export function requireString(values: FlagValues, flag: string): string {
  const v = values[flag];
  if (typeof v !== "string" || v.length === 0) {
    throw new UsageError(`Missing required flag --${flag}.`);
  }
  return v;
}

/** Read an optional non-empty string flag. */
export function optionalString(values: FlagValues, flag: string): string | undefined {
  const v = values[flag];
  if (typeof v !== "string") return undefined;
  if (v.length === 0) throw new UsageError(`--${flag} cannot be empty.`);
  return v;
}

/** Parse a string flag as a positive integer within [1, max]. */
export function positiveInt(values: FlagValues, flag: string, fallback: number, max: number): number {
  const v = values[flag];
  if (typeof v !== "string") return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) {
    throw new UsageError(`--${flag} must be a positive integer, got "${v}".`);
  }
  if (n > max) throw new UsageError(`--${flag} must be at most ${max}, got ${n}.`);
  return n;
}
