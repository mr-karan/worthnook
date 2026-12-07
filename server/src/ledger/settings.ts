import { eq } from "drizzle-orm";

import { currencyMinorDigits } from "../config.ts";
import type { AppConfig } from "../config.ts";
import type { DbOrTx } from "../repos/command.ts";
import { settings } from "../db/schema.ts";
import { todayInTimezone } from "../time.ts";

export const SETTINGS_ID = "household";

export interface LedgerSettings {
  currencyCode: string;
  minorDigits: number;
  salaryDay: number;
  timezone: string;
}

/** First boot stores the env's currency and timezone; later boots refuse a different currency, because every stored integer relies on its scale. */
export function ensureLedgerSettings(db: DbOrTx, config: Pick<AppConfig, "defaultCurrency" | "timezone">): void {
  const existing = db.select().from(settings).where(eq(settings.id, SETTINGS_ID)).get();
  if (!existing) {
    db.insert(settings).values({ id: SETTINGS_ID, currencyCode: config.defaultCurrency, timezone: config.timezone })
      .onConflictDoNothing().run();
    return;
  }
  if (existing.currencyCode !== config.defaultCurrency) {
    throw new Error(
      `ledger currency is locked to ${existing.currencyCode}; refusing WORTHNOOK_DEFAULT_CURRENCY=${config.defaultCurrency}`,
    );
  }
}

export function readSettings(db: DbOrTx): LedgerSettings {
  const row = db.select().from(settings).where(eq(settings.id, SETTINGS_ID)).get();
  if (!row) throw new Error("settings has no household row; ensureLedgerSettings must run at boot");
  return {
    currencyCode: row.currencyCode,
    minorDigits: currencyMinorDigits(row.currencyCode),
    salaryDay: row.salaryDay,
    timezone: row.timezone,
  };
}

export function salaryDay(db: DbOrTx): number {
  return db.select({ salaryDay: settings.salaryDay }).from(settings)
    .where(eq(settings.id, SETTINGS_ID)).get()?.salaryDay ?? 1;
}

/** Dates follow the household's civil day, not the server's. */
export function householdToday(db: DbOrTx): string {
  const timezone = db.select({ timezone: settings.timezone }).from(settings)
    .where(eq(settings.id, SETTINGS_ID)).get()?.timezone ?? "UTC";
  return todayInTimezone(timezone);
}
