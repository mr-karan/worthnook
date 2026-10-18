interface CurrencyContext {
  code: string;
  locale: string;
  minorDigits: number;
  formatter: Intl.NumberFormat;
}

let currency = buildCurrency("INR");

function buildCurrency(code: string): CurrencyContext {
  const normalized = code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw new Error(`Invalid currency code: ${code}`);
  }
  const locale = normalized === "INR" ? "en-IN" : "en";
  const probe = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: normalized,
  });
  const minorDigits = probe.resolvedOptions().maximumFractionDigits ?? 2;
  return {
    code: normalized,
    locale,
    minorDigits,
    formatter: new Intl.NumberFormat(locale, {
      style: "currency",
      currency: normalized,
      minimumFractionDigits: minorDigits,
      maximumFractionDigits: minorDigits,
    }),
  };
}

export function configureCurrency(code: string, advertisedMinorDigits?: number): void {
  const next = buildCurrency(code);
  if (
    advertisedMinorDigits !== undefined &&
    (!Number.isInteger(advertisedMinorDigits) || advertisedMinorDigits !== next.minorDigits)
  ) {
    throw new Error(
      `Server currency metadata is inconsistent for ${next.code}: expected ${next.minorDigits} minor digits.`,
    );
  }
  currency = next;
}

export function activeCurrencyMinorDigits(): number {
  return currency.minorDigits;
}

/** Uses string math to avoid float error, and rejects scientific notation and junk suffixes. */
export function majorToMinor(input: string, code: string = currency.code, minorDigits: number = currency.minorDigits): number {
  const trimmed = input.trim();
  const fractionPattern = minorDigits === 0
    ? ""
    : `(?:\\.\\d{1,${minorDigits}})?`;
  if (!new RegExp(`^-?\\d+${fractionPattern}$`).test(trimmed)) {
    throw new Error(
      `Invalid amount: "${input}". Use ${code} major units with at most ${minorDigits} decimal places.`,
    );
  }
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole, fraction = ""] = unsigned.split(".");
  const scale = 10 ** minorDigits;
  const minor = Number(whole) * scale + Number(fraction.padEnd(minorDigits, "0"));
  if (!Number.isSafeInteger(minor)) throw new Error("Amount exceeds the safe integer range.");
  return negative ? -minor : minor;
}

export function formatMoney(minor: number): string {
  if (!Number.isSafeInteger(minor)) return "Unavailable";
  const scale = 10 ** currency.minorDigits;
  const body = currency.formatter.format(Math.abs(minor) / scale);
  return minor < 0 ? `-${body}` : body;
}

/** Formats a foreign amount at the server's scale. The plan currency goes through `formatMoney`. */
export function formatOriginal(minor: number, code: string, minorDigits: number): string {
  if (!Number.isSafeInteger(minor)) return "Unavailable";
  const formatter = new Intl.NumberFormat("en", {
    style: "currency",
    currency: code,
    minimumFractionDigits: minorDigits,
    maximumFractionDigits: minorDigits,
  });
  return formatter.format(Math.abs(minor) / 10 ** minorDigits);
}

export type Align = "l" | "r";

export function table(
  headers: string[],
  rows: string[][],
  aligns: Align[] = [],
): string {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)),
  );
  const pad = (value: string, i: number): string => {
    const width = widths[i] ?? value.length;
    return (aligns[i] ?? "l") === "r"
      ? value.padStart(width)
      : value.padEnd(width);
  };
  const line = (cells: string[]): string =>
    cells.map((c, i) => pad(c, i)).join("  ").trimEnd();
  const out = [line(headers), widths.map((w) => "-".repeat(w)).join("  ")];
  for (const row of rows) out.push(line(row));
  return out.join("\n");
}
