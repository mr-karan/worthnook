import { Database } from "bun:sqlite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";

import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { storedPlanCurrency } from "../ledger/currency.ts";
import { accounts, categories, categoryGroups, currencies, transactions } from "../db/schema.ts";
import { searchTransactions, type TransactionSearchParams } from "./search.ts";
import { attachTransactionTags } from "./tags.ts";

// The search maximum page. A cursor walk avoids holding a statement iterator open for the whole download.
const PAGE_SIZE = "200";

interface Snapshot {
  db: Db;
  close(): void;
}

/**
 * A read transaction on its own connection keeps one WAL snapshot, so a row edited
 * mid-download is neither repeated nor lost. An in-memory database cannot be opened twice.
 */
function openSnapshot(db: Db): Snapshot {
  const main = db.$client;
  if (main.filename === ":memory:") return { db, close: () => {} };
  const reader = new Database(main.filename, { readonly: true });
  try {
    reader.run("PRAGMA busy_timeout = 5000");
    reader.run("BEGIN");
  } catch (error) {
    reader.close();
    throw error;
  }
  // `close(true)` finalizes drizzle's prepared statements so the read transaction ends now.
  return { db: drizzle(reader, { schema }), close: () => reader.close(true) };
}

const COLUMNS = [
  "date", "account", "payee", "category", "category_group", "amount", "amount_minor",
  "currency", "notes", "tags", "cleared", "reconciled",
  "origin", "origin_ref", "transfer", "booking_reference",
  "document_reference", "reward_points_used", "plan_amount_minor", "original_amount_minor",
  "original_currency", "id",
] as const;

// Spreadsheets run these cell starts as formulas, and payees, notes and SMS text are attacker-influenceable.
const FORMULA_START = /^[=+\-@\t\r]/;

/** RFC 4180: quote a field holding a comma, quote or line break; double inner quotes. */
function quoteField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

function textCell(value: string | null): string {
  if (value === null) return "";
  return quoteField(FORMULA_START.test(value) ? `'${value}` : value);
}

/** Never prefixed: the leading minus is a sign, not a formula. */
function numberCell(value: number | null): string {
  return value === null ? "" : String(value);
}

export function formatMinorUnits(amount: number, minorDigits: number): string {
  const sign = amount < 0 ? "-" : "";
  const digits = String(Math.abs(amount)).padStart(minorDigits + 1, "0");
  if (minorDigits === 0) return `${sign}${digits}`;
  return `${sign}${digits.slice(0, -minorDigits)}.${digits.slice(-minorDigits)}`;
}

function csvLine(cells: string[]): string {
  return `${cells.join(",")}\r\n`;
}

export interface TransactionCsvExport {
  nextChunk(): string | null;
  close(): void;
}

/** The first page is read before returning, so a refused filter is a 400 before any byte is sent. */
export function openTransactionCsv(db: Db, params: TransactionSearchParams): TransactionCsvExport {
  const snapshot = openSnapshot(db);
  try {
    return csvExport(snapshot, params);
  } catch (error) {
    snapshot.close();
    throw error;
  }
}

function csvExport(snapshot: Snapshot, params: TransactionSearchParams): TransactionCsvExport {
  const db = snapshot.db;
  const pageParams = { ...params, limit: PAGE_SIZE, totals: undefined };
  const first = searchTransactions(db, { ...pageParams, cursor: undefined });
  const { currencyCode, minorDigits } = storedPlanCurrency(db);
  const accountRows = db.select({ id: accounts.id, name: accounts.name, currencyCode: accounts.currencyCode }).from(accounts).all();
  const accountName = new Map(accountRows.map((row) => [row.id, row.name]));
  // `amount` is in the account's own currency and scale.
  const digitsByCode = new Map(db.select().from(currencies).all().map((row) => [row.code, row.minorDigits]));
  const accountCurrency = new Map(accountRows.map((row) => [row.id, row.currencyCode === null
    ? { code: currencyCode, minorDigits }
    : { code: row.currencyCode, minorDigits: digitsByCode.get(row.currencyCode) ?? minorDigits }]));
  const category = new Map(db.select({ id: categories.id, name: categories.name, group: categoryGroups.name })
    .from(categories).leftJoin(categoryGroups, eq(categories.groupId, categoryGroups.id)).all()
    .map((row) => [row.id, row]));

  function rowCells(row: typeof transactions.$inferSelect, tagNames: string[]): string[] {
    const rowCategory = row.categoryId === null ? undefined : category.get(row.categoryId);
    const own = accountCurrency.get(row.accountId) ?? { code: currencyCode, minorDigits };
    return [
      textCell(row.date),
      textCell(accountName.get(row.accountId) ?? row.accountId),
      textCell(row.payeeName),
      textCell(rowCategory?.name ?? null),
      textCell(rowCategory?.group ?? null),
      formatMinorUnits(row.amountCents, own.minorDigits),
      numberCell(row.amountCents),
      textCell(own.code),
      textCell(row.notes),
      textCell(tagNames.join("; ")),
      textCell(String(row.cleared)),
      textCell(String(row.reconciled)),
      textCell(row.origin),
      textCell(row.originRef),
      textCell(row.transferAccountId === null ? null : accountName.get(row.transferAccountId) ?? row.transferAccountId),
      textCell(row.bookingReference),
      textCell(row.documentReference),
      numberCell(row.rewardPointsUsed),
      numberCell(row.planAmountCents),
      numberCell(row.originalAmountCents),
      textCell(row.originalCurrency),
      textCell(row.id),
    ];
  }

  function pageChunk(rows: Array<typeof transactions.$inferSelect>): string {
    return attachTransactionTags(db, rows)
      .map((row) => csvLine(rowCells(row, row.tags.map((tag) => tag.name))))
      .join("");
  }

  let pending: string | null = csvLine([...COLUMNS]) + pageChunk(first.transactions);
  let cursor = first.nextCursor;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    snapshot.close();
  };
  return {
    nextChunk() {
      if (pending !== null) {
        const chunk = pending;
        pending = null;
        return chunk;
      }
      if (closed || cursor === null) {
        close();
        return null;
      }
      try {
        const page = searchTransactions(db, { ...pageParams, cursor });
        cursor = page.nextCursor;
        return pageChunk(page.transactions);
      } catch (error) {
        close();
        throw error;
      }
    },
    close,
  };
}
