// The one money display boundary: integer minor units in, text out; INR keeps lakh/crore grouping via en-IN.

interface ActiveCurrency {
  code: string;
  locale: string;
  minorDigits: number;
  symbol: string;
  /** "$" where the symbol is "CA$". */
  narrowSymbol: string;
  nf: Intl.NumberFormat;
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
  const narrowSymbol = new Intl.NumberFormat(locale, { style: "currency", currency: upper, currencyDisplay: "narrowSymbol" })
    .formatToParts(0).find((p) => p.type === "currency")?.value ?? symbol;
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
  return { code: upper, locale, minorDigits, symbol, narrowSymbol, nf, wholeNf, compactNf };
}

let active: ActiveCurrency = build(DEFAULT_CODE);
// The boot formatter only keeps chrome legible; no write is authored until the server sends currency metadata.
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

export function currencySymbol(): string {
  return active.symbol;
}

export function currencyMinorDigits(): number {
  return active.minorDigits;
}

export const currencyCode = () => active.code;

/** "0.00" at the currency's own scale. */
export const amountPlaceholder = () => (0).toFixed(active.minorDigits);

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
  | "below_zero"
  | "unclear_comma"
  | "zero"
  | "too_many_decimals"
  | "too_large"
  | "unavailable";

export type MajorUnitReading = { ok: true; minor: number } | { ok: false; error: MajorUnitError };

// Whole units, plain or grouped by commas the Indian way (1,00,000) or the Western way (100,000).
const WHOLE = String.raw`\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3}`;
const AMOUNT = new RegExp(`^(-?)(${WHOLE})(?:\\.(\\d+))?$`);
// The European way, with a comma before the decimals: 32,50, 1.234,56 or 12 345,67.
const DECIMAL_COMMA = /^(-?)(\d+|[1-9]\d{0,2}(?:\.\d{3})+|[1-9]\d{0,2}(?:\s\d{3})+),(\d+)$/;
// With three decimals this is 1500 or 1.500, and nothing in it says which.
const UNCLEAR_COMMA = /^-?[1-9]\d{0,2},\d{3}$/;
// Nobody groups 500 as 0,500. It is half of something, or a slip.
const ZERO_GROUP = /^-?0+,/;

/** Exact major-unit text to minor units, or the reason it is not one: no exponents, suffixes, excess precision or rounding. */
export function readMajorUnitsAt(
  raw: string,
  digits: number,
  { allowNegative = false, allowZero = false }: MajorUnitParseOptions = {},
): MajorUnitReading {
  const value = raw.trim();
  if (value === "") return { ok: false, error: "empty" };
  if (digits >= 3 && UNCLEAR_COMMA.test(value)) return { ok: false, error: "unclear_comma" };
  // Otherwise 1,234 means 1234. A comma starts decimals only where that reading is impossible.
  const match = (ZERO_GROUP.test(value) ? null : AMOUNT.exec(value)) ?? DECIMAL_COMMA.exec(value);
  if (!match) return { ok: false, error: "not_a_number" };
  if (match[1] === "-" && !allowNegative) return { ok: false, error: "negative" };
  const fraction = match[3] ?? "";
  if (fraction.length > digits) return { ok: false, error: "too_many_decimals" };

  const whole = BigInt(match[2]!.replace(/[,.\s]/g, ""));
  const minor = whole * 10n ** BigInt(digits) + BigInt(fraction.padEnd(digits, "0") || "0");
  const signed = match[1] === "-" ? -minor : minor;
  if (!allowZero && signed === 0n) return { ok: false, error: "zero" };
  if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    return { ok: false, error: "too_large" };
  }
  return { ok: true, minor: Number(signed) };
}

/** An amount as people write it: "₹1,500", "Rs. 1,500" and "1,500/-" are the number between the marks. Another currency's mark stays, and is refused. */
function withoutCurrencyMarks(raw: string): string {
  const marks = [active.symbol, active.narrowSymbol, active.code, ...(active.code === "INR" ? ["Rs.", "Rs"] : [])];
  let value = raw.trim();
  const minus = value.startsWith("-") ? "-" : "";
  value = value.slice(minus.length).trim();
  const lower = value.toLowerCase();
  const before = marks.find((mark) => lower.startsWith(mark.toLowerCase()));
  const after = marks.find((mark) => lower.endsWith(mark.toLowerCase()));
  if (before) value = value.slice(before.length);
  else if (after) value = value.slice(0, -after.length);
  if (active.code === "INR") value = value.replace(/\/-\s*$/, "");
  value = value.trim();
  // "12 500" is 12500. Spaces and commas are never mixed.
  if (/^[1-9]\d{0,2}(?:\s\d{2,3})*\s\d{3}(?:\.\d+)?$/.test(value)) value = value.replace(/\s/g, "");
  return minus + value;
}

/** The same reading in the household currency; refused until the server has sent its scale. */
export function readMajorUnits(raw: string, options: MajorUnitParseOptions = {}): MajorUnitReading {
  if (!currencyMetadataValidated) return { ok: false, error: "unavailable" };
  const reading = readMajorUnitsAt(withoutCurrencyMarks(raw), active.minorDigits, options);
  return !reading.ok && reading.error === "not_a_number" ? readSum(raw, options) ?? reading : reading;
}

/** "200+50" or "1200 - 150", or null when the text is not a sum. */
function readSum(raw: string, { allowNegative = false, allowZero = false }: MajorUnitParseOptions): MajorUnitReading | null {
  const text = active.code === "INR" ? raw.trim().replace(/\/-$/, "") : raw.trim();
  const [first, ...rest] = text.split(/(?=[+-])/);
  if (!first || !rest.length) return null;
  let total = 0;
  for (const [sign, term] of [["+", first], ...rest.map((part) => [part[0], part.slice(1)])]) {
    const reading = readMajorUnitsAt(withoutCurrencyMarks(term!), active.minorDigits, { allowNegative: term === first, allowZero: true });
    if (!reading.ok) return { ok: false, error: reading.error === "empty" ? "not_a_number" : reading.error };
    total += sign === "-" ? -reading.minor : reading.minor;
    if (!Number.isSafeInteger(total)) return { ok: false, error: "too_large" };
  }
  if (total < 0 && !allowNegative) return { ok: false, error: "below_zero" };
  if (total === 0 && !allowZero) return { ok: false, error: "zero" };
  return { ok: true, minor: total };
}

/** What the typed text comes to, when that is not plain from the text itself: a sum, or a comma before the decimals. */
export function amountPreview(raw: string, options: MajorUnitParseOptions = {}): string | null {
  const reading = readMajorUnits(raw, options);
  if (!reading.ok) return null;
  const plain = withoutCurrencyMarks(raw);
  return AMOUNT.test(plain) && !ZERO_GROUP.test(plain) ? null : `= ${fmtExact(reading.minor)}`;
}

/** One plain sentence per reason, with an example at the currency's own scale. */
export function majorUnitErrorText(error: MajorUnitError, digits: number): string {
  const example = digits === 0 ? "250 or 1,250" : `250 or 1,250.${"5".padEnd(digits, "0")}`;
  switch (error) {
    case "empty": return "Enter an amount.";
    case "not_a_number": return `Enter a number, such as ${example}.`;
    case "below_zero": return "This comes to less than zero.";
    case "unclear_comma": return `This comma could mean thousands or decimals. Type 1500 or 1.${"5".padEnd(digits, "0")}.`;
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

export function formatMajorUnits(cents: number): string {
  const digits = active.minorDigits;
  if (!Number.isSafeInteger(cents)) return "";
  const sign = cents < 0 ? "-" : "";
  const absolute = BigInt(Math.abs(cents));
  if (digits === 0) return `${sign}${absolute}`;
  const divisor = 10n ** BigInt(digits);
  const fraction = String(absolute % divisor).padStart(digits, "0");
  return `${sign}${absolute / divisor}.${fraction}`;
}

export function fmtExact(cents: number): string {
  return active.nf.format(cents / scale());
}

function hasFraction(cents: number) {
  return cents % scale() !== 0;
}

/** Decide once for the column, including totals that share its alignment. */
export function moneyColumn(values: readonly number[]) {
  return values.some(hasFraction) ? fmtExact : fmtCents;
}

export function fmtCents(cents: number | null | undefined): string {
  const amount = cents ?? 0;
  return hasFraction(amount) ? fmtExact(amount) : active.wholeNf.format(amount / scale());
}

/** Whole units for a column with thousands in it, where the smaller ones are noise. The exact figures belong beside or behind it. */
export function roundedColumn(values: readonly number[]) {
  if (!values.some((cents) => Math.abs(cents) >= 1_000 * scale())) return moneyColumn(values);
  return (cents: number) => Math.abs(cents) < scale() ? fmtCents(cents) : active.wholeNf.format(Math.round(cents / scale()));
}

export function fmtWholeUnitsDown(cents: number): string {
  return active.wholeNf.format(Math.floor(cents / scale()));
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
