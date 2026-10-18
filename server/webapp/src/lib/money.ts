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

/**
 * Parse a human-entered major-unit amount exactly into minor units. Stricter
 * than parseFloat: no exponents, suffixes, grouping, excess precision or
 * rounding. Sign policy stays explicit at the callsite.
 */
export function parseMajorUnits(
  raw: string,
  options: MajorUnitParseOptions = {},
): number | null {
  if (!currencyMetadataValidated) return null;
  return parseMajorUnitsAt(raw, active.minorDigits, options);
}

/** The same exact parse at a stated scale, for an amount in another currency. */
export function parseMajorUnitsAt(
  raw: string,
  digits: number,
  { allowNegative = false, allowZero = false }: MajorUnitParseOptions = {},
): number | null {
  const value = raw.trim();
  const fraction = digits === 0 ? "" : `(?:\\.(\\d{1,${digits}}))?`;
  const match = new RegExp(`^(-?)(\\d+)${fraction}$`).exec(value);
  if (!match) return null;
  if (match[1] === "-" && !allowNegative) return null;

  const whole = BigInt(match[2]);
  const decimal = digits === 0 ? "" : (match[3] ?? "").padEnd(digits, "0");
  const minor = whole * 10n ** BigInt(digits) + BigInt(decimal || "0");
  const signed = match[1] === "-" ? -minor : minor;
  if ((!allowZero && signed === 0n) || signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
    return null;
  }
  return Number(signed);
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
