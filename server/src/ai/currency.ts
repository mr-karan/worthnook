import type { AppConfig } from "../config.ts";

/** Null means unstated. A malformed non-empty value passes through uppercased so it fails the home-currency check instead of reading as home. */
export function normalizeCurrency(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const code = raw.trim().toUpperCase();
  return code.length === 0 ? null : code;
}

/** Routes answer 422: a foreign candidate is rejected, never booked at a guessed rate. */
export class UnsupportedForeignCurrencyError extends Error {
  constructor(
    readonly currency: string,
    readonly homeCurrency: string,
  ) {
    super(
      `foreign currency amount (${currency}) — cannot safely book without an explicit settled ${homeCurrency} figure`,
    );
    this.name = "UnsupportedForeignCurrencyError";
  }
}

export function assertHomeCurrency(
  currency: string | null,
  config: Pick<AppConfig, "defaultCurrency">,
): void {
  if (currency !== null && currency !== config.defaultCurrency) {
    throw new UnsupportedForeignCurrencyError(currency, config.defaultCurrency);
  }
}
