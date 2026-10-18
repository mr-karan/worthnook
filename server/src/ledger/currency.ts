import { eq } from "drizzle-orm";

import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import { currencies, settings } from "../db/schema.ts";

export const SETTINGS_ID = "household";

/**
 * Locks money interpretation on first boot: every stored integer amount relies on the currency's
 * precision, so an operator migrates data deliberately instead of changing
 * WORTHNOOK_DEFAULT_CURRENCY under a live database.
 */
export function ensureLedgerCurrency(db: Db, config: Pick<AppConfig, "defaultCurrency" | "currencyMinorDigits">): void {
  db.transaction((tx) => {
    const existing = tx.select().from(settings).where(eq(settings.id, SETTINGS_ID)).get();
    const digits = existing && tx.select().from(currencies).where(eq(currencies.code, existing.currencyCode)).get();
    if (!existing) {
      tx.insert(settings).values({ id: SETTINGS_ID, currencyCode: config.defaultCurrency }).run();
      tx.insert(currencies).values({ code: config.defaultCurrency, minorDigits: config.currencyMinorDigits })
        .onConflictDoNothing().run();
      const stored = tx.select().from(currencies).where(eq(currencies.code, config.defaultCurrency)).get();
      if (stored?.minorDigits !== config.currencyMinorDigits) {
        throw new Error(`currency ${config.defaultCurrency} is frozen at ${stored?.minorDigits} minor digits; refusing ${config.currencyMinorDigits}`);
      }
      return;
    }
    if (existing.currencyCode !== config.defaultCurrency || digits?.minorDigits !== config.currencyMinorDigits) {
      throw new Error(
        `ledger currency is locked to ${existing.currencyCode} (${digits?.minorDigits} minor digits); refusing WORTHNOOK_DEFAULT_CURRENCY=${config.defaultCurrency}`,
      );
    }
  });
}

export function storedPlanCurrency(db: Db): { currencyCode: string; minorDigits: number } {
  const row = db.select({ currencyCode: settings.currencyCode, minorDigits: currencies.minorDigits })
    .from(settings).innerJoin(currencies, eq(currencies.code, settings.currencyCode))
    .where(eq(settings.id, SETTINGS_ID)).get();
  if (!row) throw new Error("settings has no household row");
  return row;
}
