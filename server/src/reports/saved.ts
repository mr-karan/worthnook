import { eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { accounts, categories, savedReports, transactions, users } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import type { DbOrTx } from "../repos/command.ts";
import type { Db } from "../db/index.ts";
import { nameField, tagField, ymdField } from "../routes/_fields.ts";
import { nowMs } from "../time.ts";
import { searchTransactions, type SpendingTotals } from "../transactions/search.ts";
import { sameTag, tagSpelling } from "../transactions/tags.ts";

const ids = z.array(z.string().min(1).max(128)).min(1).max(200);

/** The transaction search's own filters, under its own names. Values in one filter are alternatives; all filters must match. */
export const reportFilters = z.strictObject({
  query: z.string().trim().min(1).max(512).optional().describe("Text in the payee or notes"),
  startDate: ymdField.optional(),
  endDate: ymdField.optional().describe("Leave out for a report that keeps growing"),
  accountId: ids.optional(),
  categoryId: ids.optional(),
  excludeCategoryId: ids.optional(),
  filterPayee: z.array(nameField).min(1).max(200).optional().describe("Exact payee names"),
  tag: z.array(tagField).min(1).max(200).optional(),
  excludeTag: z.array(tagField).min(1).max(200).optional(),
  createdBy: ids.optional().describe("IDs of the people who logged them"),
  uncategorised: z.literal(true).optional(),
}).refine(({ startDate, endDate }) => !startDate || !endDate || startDate <= endDate, "startDate must be on or before endDate");
export type ReportFilters = z.output<typeof reportFilters>;

type SavedReport = typeof savedReports.$inferSelect;
/** A filter value that matches nothing the ledger still has. `name` is null when the change history no longer knows it. */
export interface GoneFilter { filter: "accountId" | "categoryId" | "excludeCategoryId" | "filterPayee" | "tag" | "excludeTag" | "createdBy"; value: string; name: string | null }

const REFERENCES = [["accountId", accounts], ["categoryId", categories], ["excludeCategoryId", categories]] as const;

/** Accounts and categories that were deleted, and payees and tags no transaction has. */
export function goneFilters(db: DbOrTx, filters: ReportFilters): GoneFilter[] {
  const gone: GoneFilter[] = [];
  for (const [filter, table] of REFERENCES) {
    const wanted = filters[filter];
    if (!wanted) continue;
    const found = new Set(db.select({ id: table.id }).from(table).where(inArray(table.id, wanted)).all().map(row => row.id));
    for (const value of wanted) if (!found.has(value)) gone.push({ filter, value, name: deletedName(db, filter === "accountId" ? "accounts" : "categories", value) });
  }
  if (filters.filterPayee) {
    const found = new Set(db.selectDistinct({ name: transactions.payeeName }).from(transactions).where(inArray(transactions.payeeName, filters.filterPayee)).all().map(row => row.name));
    for (const value of filters.filterPayee) if (!found.has(value)) gone.push({ filter: "filterPayee", value, name: value });
  }
  if (filters.createdBy) {
    // Somebody removed from the household still has the entries they logged.
    const found = new Set([
      ...db.select({ id: users.id }).from(users).where(inArray(users.id, filters.createdBy)).all().map(row => row.id),
      ...db.selectDistinct({ id: transactions.createdByUserId }).from(transactions).where(inArray(transactions.createdByUserId, filters.createdBy)).all().map(row => row.id),
    ]);
    for (const value of filters.createdBy) if (!found.has(value)) gone.push({ filter: "createdBy", value, name: null });
  }
  if (filters.tag || filters.excludeTag) {
    const { has } = tagSpelling(db);
    for (const filter of ["tag", "excludeTag"] as const) {
      for (const value of filters[filter] ?? []) if (!has(value)) gone.push({ filter, value, name: value });
    }
  }
  return gone;
}

/** The name a row had when it was deleted. */
function deletedName(db: DbOrTx, table: string, id: string): string | null {
  return db.all<{ name: string }>(sql`SELECT json_extract(r.value, '$.before.name') AS name FROM changes c, json_each(c.rows) r
    WHERE instr(c.rows, ${id}) > 0 AND json_extract(r.value, '$.table') = ${table}
      AND json_extract(r.value, '$.before.id') = ${id} AND json_extract(r.value, '$.after') IS NULL
    ORDER BY c.id DESC LIMIT 1`)[0]?.name ?? null;
}

/** Refuse what no transaction could match, so a filter that is gone later was once real. */
export function requireReportFilters(db: DbOrTx, filters: ReportFilters) {
  const gone = goneFilters(db, filters);
  if (gone.length) throw new DomainError("A report cannot use an account, category, payee, tag or person that is not in the ledger.", 400, "report_filter_gone", { gone });
}

export function requireReport(db: DbOrTx, id: string): SavedReport {
  const row = db.select().from(savedReports).where(eq(savedReports.id, id)).get();
  if (!row) throw new DomainError("Report not found", 404, "report_not_found");
  return row;
}

export function requireFreeName(db: DbOrTx, name: string, id?: string) {
  const same = db.select({ id: savedReports.id, name: savedReports.name }).from(savedReports).all()
    .find(row => row.id !== id && row.name.toLocaleLowerCase("en-US") === name.toLocaleLowerCase("en-US"));
  if (same) throw new DomainError(`You already have a report named ${same.name}.`, 409, "report_name_taken", { id: same.id });
}

/**
 * A report with its figures from the ledger now. One gone filter is enough to withhold them: without a category's filter
 * the report could cover every category, and a deleted category's own transactions are uncategorised and cannot be told apart.
 */
export function readReport(db: Db, report: SavedReport): { report: SavedReport; gone: GoneFilter[]; totals: SpendingTotals | null } {
  const gone = goneFilters(db, report.filters);
  if (gone.length) return { report, gone, totals: null };
  const { accountId, categoryId, excludeCategoryId, filterPayee, tag, excludeTag, uncategorised, ...rest } = report.filters;
  const { totals } = searchTransactions(db, {
    ...rest, accountIds: accountId, categoryIds: categoryId, excludeCategoryIds: excludeCategoryId, filterPayeeNames: filterPayee, tags: tag, excludeTags: excludeTag,
    ...(uncategorised && { uncategorised: "true" }), totals: "spending", limit: "1",
  });
  return { report, gone, totals: totals as SpendingTotals };
}

/** Follow a renamed tag in every report that filters by it. */
export function renameTagInReports(tx: DbOrTx, from: string, to: string) {
  for (const report of tx.select().from(savedReports).all()) {
    const filters = { ...report.filters };
    for (const filter of ["tag", "excludeTag"] as const) {
      const names = filters[filter]?.map(name => sameTag(name, from) ? to : name);
      if (names) filters[filter] = names.filter((name, i) => names.findIndex(other => sameTag(other, name)) === i);
    }
    if (JSON.stringify(filters) !== JSON.stringify(report.filters)) tx.update(savedReports).set({ filters, updatedAt: nowMs() }).where(eq(savedReports.id, report.id)).run();
  }
}
