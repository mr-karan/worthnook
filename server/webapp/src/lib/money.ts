// The single display boundary for money: integer minor units in, text out.
// INR keeps lakh/crore grouping via en-IN; other currencies use Intl.NumberFormat.

interface ActiveCurrency {
  code: string;
  locale: string;
  minorDigits: number;
  symbol: string;
  nf: Intl.NumberFormat;
  /** Whole-major-unit display, with half-away-from-zero rounding. */
  wholeNf: Intl.NumberFormat;
  /** Compact formatter for non-INR currencies (Cr/L/K is bespoke for INR). */
  compactNf: Intl.NumberFormat | null;
}

const DEFAULT_CODE = "INR";

function build(code: string, configuredMinorDigits?: number): ActiveCurrency {
  const upper = code.toUpperCase();
  const locale = upper === "INR" ? "en-IN" : "en";
  // Probe once for the currency's fraction digits (JPY 0, others 2) and pin the formatter to them.
  const probe = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: upper,
  });
  const minorDigits = configuredMinorDigits ?? probe.resolvedOptions().maximumFractionDigits ?? 2;
  const nf = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: upper,
    minimumFractionDigits: minorDigits,
    maximumFractionDigits: minorDigits,
  });
  const wholeNf = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: upper,
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
  const symbol =
    probe.formatToParts(0).find((p) => p.type === "currency")?.value ?? upper;
  const compactNf =
    upper === "INR"
      ? null
      : new Intl.NumberFormat(locale, {
          notation: "compact",
          compactDisplay: "short",
          style: "currency",
          currency: upper,
          minimumFractionDigits: 0,
          maximumFractionDigits: 1,
        });
  return { code: upper, locale, minorDigits, symbol, nf, wholeNf, compactNf };
}

let active: ActiveCurrency = build(DEFAULT_CODE);
// A default formatter keeps chrome legible while booting, but no write may be
// authored until the server supplies currency metadata: never assume INR/2 digits.
let currencyMetadataValidated = false;

function validCurrencyMetadata(
  code: string | null | undefined,
  minorDigits: number | null | undefined,
): { code: string; minorDigits: number } | null {
  if (typeof code !== "string" || !/^[A-Za-z]{3}$/.test(code.trim())) return null;
  if (typeof minorDigits !== "number" || !Number.isInteger(minorDigits) || minorDigits < 0 || minorDigits > 6) return null;
  return { code: code.trim().toUpperCase(), minorDigits };
}

export function setActiveCurrencyMetadata(
  code: string | null | undefined,
  minorDigits: number | null | undefined,
): boolean {
  const valid = validCurrencyMetadata(code, minorDigits);
  if (!valid) {
    resetActiveCurrencyMetadata();
    return false;
  }
  try {
    active = build(valid.code, valid.minorDigits);
    currencyMetadataValidated = true;
    return true;
  } catch {
    resetActiveCurrencyMetadata();
    return false;
  }
}

/** Forget a failed/stale users response and return writes to a blocked state. */
export function resetActiveCurrencyMetadata(): void {
  active = build(DEFAULT_CODE);
  currencyMetadataValidated = false;
}

// Every held currency with the scale the server froze for it; never use Intl's, which differs by runtime.
let currencyDigitsByCode = new Map<string, number>();

export function setCurrencyRegistry(list: ReadonlyArray<{ code: string; minorDigits: number }>): void {
  currencyDigitsByCode = new Map(list.map((entry) => [entry.code.toUpperCase(), entry.minorDigits]));
}

/** The frozen scale for a code the ledger holds, or null when it has not met it. */
export function knownCurrencyDigits(code: string): number | null {
  return currencyDigitsByCode.get(code.toUpperCase()) ?? null;
}

export function formatMajorUnitsAt(cents: number, code: string): string {
  const digits = knownCurrencyDigits(code);
  return digits === null ? "" : formatMajorUnitsWithDigits(cents, digits);
}

/** Minor units of another currency as text such as "¥3,500"; null digits read as unavailable. */
export function fmtOther(cents: number, code: string, digits: number | null = knownCurrencyDigits(code)): string {
  if (digits === null) return `${code} ${cents}`;
  return new Intl.NumberFormat("en", {
    style: "currency", currency: code.toUpperCase(), minimumFractionDigits: digits, maximumFractionDigits: digits,
  }).format(cents / 10 ** digits);
}

/** The frozen scale of an account's currency: the plan formatter's for the plan currency, null when unknown. */
export function currencyDigitsIn(code: string): number | null {
  return code.toUpperCase() === active.code ? active.minorDigits : knownCurrencyDigits(code);
}

/** Minor units of an account's currency as text. The plan currency keeps its own grouping (lakh for INR). */
export function fmtCentsIn(cents: number, code: string): string {
  if (code.toUpperCase() === active.code) return active.nf.format(cents / scale());
  return fmtOther(cents, code);
}

/** Exact parse at an account's frozen scale; null until the server has sent currency metadata. */
export function parseMajorUnitsIn(raw: string, code: string, options: MajorUnitParseOptions = {}): number | null {
  const digits = currencyDigitsIn(code);
  if (!currencyMetadataValidated || digits === null) return null;
  return parseMajorUnitsAt(raw, digits, options);
}

/** Editable major-unit text at an account's frozen scale, or "" when the scale is unknown. */
export function formatMajorUnitsIn(cents: number, code: string): string {
  const digits = currencyDigitsIn(code);
  return digits === null ? "" : formatMajorUnitsWithDigits(cents, digits);
}

export function currencySymbol(): string {
  return active.symbol;
}

export function currencyMinorDigits(): number {
  return active.minorDigits;
}

function scale(): number {
  return Math.pow(10, active.minorDigits);
}

export interface MajorUnitParseOptions {
  /** Most money-entry fields are unsigned; balances may deliberately be negative. */
  allowNegative?: boolean;
  /** Use for fields where zero is a meaningful value (for example a budget assignment). */
  allowZero?: boolean;
}

/** Why typed money text is not an amount; each reason has its own sentence. */
export type MajorUnitError =
  | "empty"
  | "not_a_number"
  | "negative"
  | "zero"
  | "too_many_decimals"
  | "too_large"
  | "unavailable";

export type MajorUnitReading = { ok: true; minor: number } | { ok: false; error: MajorUnitError };

// Whole units, plain or grouped by commas the Indian way (1,00,000) or the Western way (100,000).
const WHOLE = String.raw`\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3}`;
const AMOUNT = new RegExp(`^(-?)(${WHOLE})(?:\\.(\\d+))?$`);

/**
 * Read typed major-unit money exactly into minor units, or say why it is not
 * an amount. Stricter than parseFloat: no exponents, suffixes, excess precision
 * or rounding. Digit grouping commas are allowed. Sign policy stays explicit.
 */
export function readMajorUnitsAt(
  raw: string,
  digits: number,
  { allowNegative = false, allowZero = false }: MajorUnitParseOptions = {},
): MajorUnitReading {
  const value = raw.trim();
  if (value === "") return { ok: false, error: "empty" };
  const match = AMOUNT.exec(value);
  if (!match) return { ok: false, error: "not_a_number" };
  if (match[1] === "-" && !allowNegative) return { ok: false, error: "negative" };
  const fraction = match[3] ?? "";
  if (fraction.length > digits) return { ok: false, error: "too_many_decimals" };

  const whole = BigInt(match[2]!.replaceAll(",", ""));
  const minor = whole * 10n ** BigInt(digits) + BigInt(fraction.padEnd(digits, "0") || "0");
  const signed = match[1] === "-" ? -minor : minor;
  if (!allowZero && signed === 0n) return { ok: false, error: "zero" };
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    return { ok: false, error: "too_large" };
  }
  return { ok: true, minor: Number(signed) };
}

/** The same reading in the household currency; refused until the server has sent its scale. */
export function readMajorUnits(raw: string, options: MajorUnitParseOptions = {}): MajorUnitReading {
  if (!currencyMetadataValidated) return { ok: false, error: "unavailable" };
  return readMajorUnitsAt(raw, active.minorDigits, options);
}

/** The same reading at an account's frozen scale. */
export function readMajorUnitsIn(raw: string, code: string, options: MajorUnitParseOptions = {}): MajorUnitReading {
  const digits = currencyDigitsIn(code);
  if (!currencyMetadataValidated || digits === null) return { ok: false, error: "unavailable" };
  return readMajorUnitsAt(raw, digits, options);
}

/** One plain sentence per reason, with an example at the currency's own scale. */
export function majorUnitErrorText(error: MajorUnitError, digits: number): string {
  const example = digits === 0 ? "250 or 1,250" : `250 or 1,250.${"5".padEnd(digits, "0")}`;
  switch (error) {
    case "empty": return "Enter an amount.";
    case "not_a_number": return `Enter a number, such as ${example}.`;
    case "negative": return "Enter the amount without a minus sign.";
    case "zero": return "Enter an amount more than zero.";
    case "too_many_decimals":
      return digits === 0
        ? "This currency has no decimals. Enter a whole number."
        : `Use ${digits} ${digits === 1 ? "decimal place" : "decimal places"} or fewer.`;
    case "too_large": return "This amount is too large.";
    case "unavailable": return "The currency is not loaded yet. Try again.";
  }
}

/** Parse a human-entered major-unit amount exactly into minor units, or null. */
export function parseMajorUnits(
  raw: string,
  options: MajorUnitParseOptions = {},
): number | null {
  const reading = readMajorUnits(raw, options);
  return reading.ok ? reading.minor : null;
}

/** The same exact parse at a stated scale, for an amount in another currency. */
export function parseMajorUnitsAt(
  raw: string,
  digits: number,
  options: MajorUnitParseOptions = {},
): number | null {
  const reading = readMajorUnitsAt(raw, digits, options);
  return reading.ok ? reading.minor : null;
}

export function formatMajorUnits(cents: number): string {
  return formatMajorUnitsWithDigits(cents, active.minorDigits);
}

function formatMajorUnitsWithDigits(cents: number, digits: number): string {
  if (!Number.isSafeInteger(cents)) return "";
  const sign = cents < 0 ? "-" : "";
  const absolute = BigInt(Math.abs(cents));
  if (digits === 0) return `${sign}${absolute}`;
  const divisor = 10n ** BigInt(digits);
  const fraction = String(absolute % divisor).padStart(digits, "0");
  return `${sign}${absolute / divisor}.${fraction}`;
}

/** Integer minor units -> currency text. Whole units are display-only. */
export function fmtCents(
  cents: number | null | undefined,
  { wholeUnits = false }: { wholeUnits?: boolean } = {},
): string {
  // Intl's default halfExpand rounding sends ties away from zero.
  const formatter = wholeUnits ? active.wholeNf : active.nf;
  return formatter.format((cents ?? 0) / scale());
}

/** Signed money that keeps a leading minus for negative balances/nets. */
export function fmtCentsSigned(cents: number | null | undefined): string {
  const v = (cents ?? 0) / scale();
  const s = active.nf.format(Math.abs(v));
  return v < 0 ? `-${s}` : s;
}

/** Compact money for large figures: Cr / L / K for INR, Intl compact otherwise. */
export function fmtCompact(cents: number | null | undefined): string {
  const major = Math.round((cents ?? 0) / scale());
  if (active.compactNf) return active.compactNf.format(major);
  const abs = Math.abs(major);
  const sign = major < 0 ? "-" : "";
  if (abs >= 1_00_00_000) return `${sign}${active.symbol}${trim(abs / 1_00_00_000)}Cr`;
  if (abs >= 1_00_000) return `${sign}${active.symbol}${trim(abs / 1_00_000)}L`;
  if (abs >= 1_000) return `${sign}${active.symbol}${trim(abs / 1_000, 1)}K`;
  return `${sign}${active.symbol}${abs.toLocaleString("en-IN")}`;
}

function trim(n: number, dp = 2): string {
  return n.toFixed(dp).replace(/\.?0+$/, "");
}
