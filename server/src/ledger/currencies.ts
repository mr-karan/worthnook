import { eq } from "drizzle-orm";

import { currencyMinorDigits } from "../config.ts";
import type { Db } from "../db/index.ts";
import { currencies } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import type { DbOrTx } from "../repos/command.ts";

export interface CurrencyDigits {
  code: string;
  minorDigits: number;
}

/**
 * Freezes a currency's decimal scale the first time the ledger meets it: Intl data differs between
 * runtimes and a stored integer means nothing without its scale. The plan currency gets its row
 * on first boot. An unknown code is a 422.
 */
export function ensureCurrency(tx: DbOrTx, rawCode: string): CurrencyDigits {
  const code = rawCode.trim().toUpperCase();
  const stored = tx.select().from(currencies).where(eq(currencies.code, code)).get();
  if (stored) return { code, minorDigits: stored.minorDigits };
  let minorDigits: number;
  try {
    minorDigits = currencyMinorDigits(code);
  } catch {
    throw new DomainError("This currency is not supported.", 422, "unsupported_currency", { currency: rawCode });
  }
  tx.insert(currencies).values({ code, minorDigits }).run();
  return { code, minorDigits };
}

/**
 * The scale a currency has or would get, without writing, so a client parses with the scale
 * `ensureCurrency` will freeze.
 */
export function currencyDigits(db: Db, plan: CurrencyDigits, rawCode: string): CurrencyDigits & { frozen: boolean } {
  const code = rawCode.trim().toUpperCase();
  if (code === plan.code) return { ...plan, frozen: true };
  const stored = db.select().from(currencies).where(eq(currencies.code, code)).get();
  if (stored) return { code, minorDigits: stored.minorDigits, frozen: true };
  try {
    return { code, minorDigits: currencyMinorDigits(code), frozen: false };
  } catch {
    throw new DomainError("This currency is not supported.", 422, "unsupported_currency", { currency: rawCode });
  }
}

/** Every currency a client may meet: the plan currency first, then the rest
 * by code. Clients take their digits from here and never from Intl. */
export function currencyList(db: Db, plan: CurrencyDigits): CurrencyDigits[] {
  const rest = db.select().from(currencies).orderBy(currencies.code).all()
    .filter((row) => row.code !== plan.code)
    .map((row) => ({ code: row.code, minorDigits: row.minorDigits }));
  return [plan, ...rest];
}
