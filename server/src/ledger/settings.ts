import { count, eq, sql } from "drizzle-orm";

import { ConfigError, currencyMinorDigits } from "../config.ts";
import type { AppConfig } from "../config.ts";
import type { User } from "../auth/owner.ts";
import type { DbOrTx } from "../repos/command.ts";
import { accounts, budgets, categoryTargets, changes, recurrences, settings, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import type { RowChange } from "./journal.ts";
import { todayInTimezone } from "../time.ts";

export const SETTINGS_ID = "household";

export interface LedgerSettings {
  currencyCode: string;
  minorDigits: number;
  salaryDay: number;
  timezone: string;
}

/** First boot stores the server's currency and timezone. After that both change only in the app. */
export function ensureLedgerSettings(db: DbOrTx, config: Pick<AppConfig, "defaultCurrency" | "timezone">): void {
  if (db.select({ id: settings.id }).from(settings).where(eq(settings.id, SETTINGS_ID)).get()) return;
  // Checked only here, so a ledger that already runs is never stopped by a setting it no longer reads.
  if (!Intl.supportedValuesOf("currency").includes(config.defaultCurrency)) {
    throw new ConfigError(`config: WORTHNOOK_DEFAULT_CURRENCY must be a currency code such as INR, got "${config.defaultCurrency}"`);
  }
  db.insert(settings).values({ id: SETTINGS_ID, currencyCode: config.defaultCurrency, timezone: config.timezone })
    .onConflictDoNothing().run();
}

const AMOUNTS = { accounts, transactions, budgets, category_targets: categoryTargets, recurrences };

/** Stored amounts are whole minor units, so they only mean something in the currency they were entered in. */
export function currencyLocked(db: DbOrTx): boolean {
  return Object.values(AMOUNTS).some(table => db.select({ one: sql`1` }).from(table).limit(1).get());
}

/** Also catches an undo that would bring an old currency back under newer amounts. */
export function refuseCurrencyChange(tx: DbOrTx, rows: RowChange[]) {
  if (!rows.some(({ table, before, after }) => table === "settings" && before && after && before.currencyCode !== after.currencyCode)) return;
  const added = (name: string) => rows.filter(row => row.table === name && !row.before).length;
  if (Object.entries(AMOUNTS).some(([name, table]) => tx.select({ n: count() }).from(table).get()!.n > added(name))) {
    throw new DomainError("The currency can't change once the ledger holds accounts or amounts.", 409, "currency_locked");
  }
}

/** These settings move everybody's figures. Checked on the rows, so a member's undo, batch or setup cannot change them either. */
export function refuseMemberSettings(rows: RowChange[], person?: User) {
  if (person?.role === "member" && rows.some(({ table }) => table === "settings")) {
    throw new DomainError("These settings apply to everyone in the household. Only an owner can change them.", 403, "forbidden");
  }
}

/** Each time the currency moved after a change, oldest first, with the one it moved from. */
export function currencyMoves(db: DbOrTx, after: number) {
  return db.all<{ id: number; currency: string }>(sql`SELECT ${changes.id} AS id, row.value ->> '$.before.currencyCode' AS currency
    FROM ${changes}, json_each(${changes.rows}) AS row
    WHERE ${changes.id} > ${after} AND row.value ->> '$.table' = 'settings'
      AND row.value ->> '$.before.currencyCode' <> row.value ->> '$.after.currencyCode' ORDER BY ${changes.id}`);
}

/** Undoing a change from before the currency moved would bring its amounts back under the wrong one. */
export function refuseOldCurrency(db: DbOrTx, change: { id: number; rows: RowChange[] }, moves?: ReturnType<typeof currencyMoves>) {
  if (!change.rows.some(row => Object.hasOwn(AMOUNTS, row.table))) return;
  const moved = (moves ?? currencyMoves(db, change.id)).find(({ id }) => id > change.id);
  if (moved && moved.currency !== readSettings(db).currencyCode) {
    throw new DomainError(`This change was made in ${moved.currency}. The ledger now uses ${readSettings(db).currencyCode}.`, 409, "currency_locked");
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

/** Writes minor units as a person would read them, such as ₹1,20,000. */
export function moneyFormat({ currencyCode, minorDigits }: { currencyCode: string; minorDigits: number }): (cents: number) => string {
  const format = new Intl.NumberFormat(currencyCode === "INR" ? "en-IN" : "en", { style: "currency", currency: currencyCode, trailingZeroDisplay: "stripIfInteger" });
  return cents => format.format(cents / 10 ** minorDigits);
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
