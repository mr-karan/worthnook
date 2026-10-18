import { monthContaining, monthWindow, monthKeySql } from "../month.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { and, eq, gte, lte, max, min, sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";

interface CoverageMonth {
  month: string;
  /** The household month's bounds. firstDate and lastDate are the evidence inside them. */
  startDate: string;
  endDate: string;
  statementRows: number;
  firstDate: string | null;
  lastDate: string | null;
}

export interface StatementCoverage {
  accountId: string;
  fromMonth: string;
  toMonth: string;
  months: CoverageMonth[];
  reconciledAt: number | null;
  reconciledBalanceCents: number | null;
  reconciledThrough: string | null;
}

/** Report the full month range, including months with no countable bank evidence. */
export function statementCoverage(
  db: Db,
  accountId: string,
  currentMonth: string,
  requestedFrom?: string,
  requestedTo?: string,
): StatementCoverage {
  const account = db.select({
    reconciledAt: accounts.reconciledAt,
    reconciledBalanceCents: accounts.reconciledBalanceCents,
  }).from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account) throw new DomainError("Account not found", 404, "not_found");

  const startDay = salaryDay(db);
  const firstStatement = db.select({ date: min(transactions.date) }).from(transactions)
    .where(and(eq(transactions.accountId, accountId), eq(transactions.origin, "statement"))).get()?.date;
  const fromMonth = requestedFrom ?? (firstStatement ? monthContaining(firstStatement, startDay) : undefined) ?? currentMonth;
  const toMonth = requestedTo ?? currentMonth;
  const firstIndex = Number(fromMonth.slice(0, 4)) * 12 + Number(fromMonth.slice(5, 7)) - 1;
  const lastIndex = Number(toMonth.slice(0, 4)) * 12 + Number(toMonth.slice(5, 7)) - 1;
  if (firstIndex > lastIndex) {
    throw new DomainError("fromMonth must be on or before toMonth", 400, "validation_failed");
  }
  if (lastIndex - firstIndex >= 36) {
    throw new DomainError("Coverage range cannot exceed 36 months", 400, "validation_failed");
  }

  const monthSql = monthKeySql(transactions.date, startDay);
  const rows = db.select({
    month: monthSql,
    statementRows: sql<number>`count(*)`,
    firstDate: min(transactions.date),
    lastDate: max(transactions.date),
  }).from(transactions).where(and(
    eq(transactions.accountId, accountId),
    eq(transactions.origin, "statement"),
    gte(transactions.date, monthWindow(fromMonth, startDay).startDate),
    lte(transactions.date, monthWindow(toMonth, startDay).endDate),
  )).groupBy(monthSql).all();
  const byMonth = new Map(rows.map((row) => [row.month, row]));
  const months: CoverageMonth[] = [];
  for (let index = firstIndex; index <= lastIndex; index++) {
    const month = `${String(Math.floor(index / 12)).padStart(4, "0")}-${String(index % 12 + 1).padStart(2, "0")}`;
    const row = byMonth.get(month);
    const { startDate, endDate } = monthWindow(month, startDay);
    months.push({
      month,
      startDate,
      endDate,
      statementRows: row?.statementRows ?? 0,
      firstDate: row?.firstDate ?? null,
      lastDate: row?.lastDate ?? null,
    });
  }

  const reconciledThrough = db.select({ date: max(transactions.date) }).from(transactions)
    .where(and(eq(transactions.accountId, accountId), eq(transactions.reconciled, true))).get()?.date ?? null;
  return { accountId, fromMonth, toMonth, months,
    reconciledAt: account.reconciledAt,
    reconciledBalanceCents: account.reconciledBalanceCents,
    reconciledThrough };
}
