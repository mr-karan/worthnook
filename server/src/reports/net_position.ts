import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";

import { withBalances } from "../accounts/balances.ts";
import { accountGroup } from "../accounts/kinds.ts";
import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { monthContaining, monthWindow } from "../month.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { addMonths } from "../time.ts";

export type NetPositionSide = "asset" | "debt";

export interface NetPositionAccount {
  id: string;
  name: string;
  kind: string;
  side: NetPositionSide;
  balanceCents: number;
  /** In the plan currency: the figure the totals add. */
  balancePlanCents: number;
}

export interface NetPosition {
  assetsCents: number;
  /** Positive while the household owes. */
  debtsCents: number;
  netCents: number;
  accounts: NetPositionAccount[];
}

export interface NetPositionMonth {
  month: string;
  asOf: string;
  assetsCents: number;
  debtsCents: number;
  netCents: number;
  changeCents: number;
}

type AccountRow = typeof accounts.$inferSelect;

/** Off-budget cash is usually an investment, which is out of scope, so it is left out (null). */
function netPositionSide(row: AccountRow): NetPositionSide | null {
  if (row.kind === "asset") return "asset";
  const group = accountGroup(row.kind);
  if (group === "cash") return row.onBudget ? "asset" : null;
  return "debt";
}

function counted(db: Db, accountIds?: readonly string[]): Array<AccountRow & { side: NetPositionSide }> {
  return db.select().from(accounts).where(and(eq(accounts.archived, false),
    accountIds ? inArray(accounts.id, [...accountIds]) : undefined))
    .orderBy(asc(accounts.sortOrder), asc(accounts.name)).all()
    .flatMap((row) => {
      const side = netPositionSide(row);
      return side === null ? [] : [{ ...row, side }];
    });
}

function positionOf(db: Db, rows: Array<AccountRow & { side: NetPositionSide }>, throughDate: string): NetPosition {
  return positionFrom(withBalances(db, rows, throughDate));
}

function positionFrom(rows: Array<AccountRow & { side: NetPositionSide; balanceCents: number; balancePlanCents: number }>): NetPosition {
  // A debt account in credit (a card overpaid) is money held, so debtsCents never holds a credit.
  const balances = rows
    .map((row) => row.side === "debt" && row.balancePlanCents > 0 ? { ...row, side: "asset" as const } : row);
  const total = (side: NetPositionSide) => balances.filter((row) => row.side === side)
    .reduce((sum, row) => sum + row.balancePlanCents, 0);
  const assetsCents = total("asset");
  const debtsCents = 0 - total("debt");
  return {
    assetsCents,
    debtsCents,
    netCents: assetsCents - debtsCents,
    accounts: balances.map((row) => ({
      id: row.id, name: row.name, kind: row.kind, side: row.side, balanceCents: row.balanceCents,
      balancePlanCents: row.balancePlanCents,
    })),
  };
}

/** The position through each date from one grouped scan, the same sums `withBalances` takes per date. */
function positionsThrough(db: Db, rows: Array<AccountRow & { side: NetPositionSide }>, dates: readonly string[]): Map<string, NetPosition> {
  const pending = [...new Set(dates)].sort();
  const result = new Map<string, NetPosition>();
  if (pending.length === 0) return result;
  // Running totals stay in SQLite's 64-bit integers; adding daily sums in JavaScript would round past 2^53.
  const daily = db.select({
    accountId: transactions.accountId,
    date: transactions.date,
    cents: sql<number>`SUM(SUM(${transactions.amountCents})) OVER (PARTITION BY ${transactions.accountId} ORDER BY ${transactions.date})`,
    planCents: sql<number>`SUM(SUM(${transactions.planAmountCents})) OVER (PARTITION BY ${transactions.accountId} ORDER BY ${transactions.date})`,
  }).from(transactions)
    .where(lte(transactions.date, pending.at(-1)!))
    .groupBy(transactions.date, transactions.accountId)
    .orderBy(transactions.date)
    .all();
  const sums = new Map(rows.map((row) => [row.id, { cents: 0, planCents: 0 }]));
  const snapshot = () => positionFrom(rows.map((row) => {
    const sum = sums.get(row.id)!;
    return { ...row, balanceCents: row.openingBalanceCents + sum.cents, balancePlanCents: row.openingBalancePlanCents + sum.planCents };
  }));
  let next = 0;
  for (const day of daily) {
    while (next < pending.length && pending[next]! < day.date) result.set(pending[next++]!, snapshot());
    if (sums.has(day.accountId)) sums.set(day.accountId, { cents: day.cents, planCents: day.planCents });
  }
  while (next < pending.length) result.set(pending[next++]!, snapshot());
  return result;
}

/** The one net position, as of today: a row dated later has not moved money yet. Every surface that shows a net figure reads it so they cannot disagree. */
export function netPosition(db: Db, today: string, accountIds?: readonly string[]): NetPosition {
  return positionOf(db, counted(db, accountIds), today);
}

/** The current month reads as of today; the month before the first is read too, so every month has a change. */
export function netPositionHistory(db: Db, months: number, endMonth: string, today: string,
  accountIds?: readonly string[]): NetPositionMonth[] {
  const rows = counted(db, accountIds);
  const startDay = salaryDay(db);
  const currentMonth = monthContaining(today, startDay);
  const firstDate = monthWindow(addMonths(endMonth, -months), startDay).endDate;
  const spans: Array<{ month: string; asOf: string }> = [];
  for (let offset = months - 1; offset >= 0; offset--) {
    const month = addMonths(endMonth, -offset);
    spans.push({ month, asOf: month === currentMonth ? today : monthWindow(month, startDay).endDate });
  }
  const positions = positionsThrough(db, rows, [firstDate, ...spans.map((span) => span.asOf)]);
  const history: NetPositionMonth[] = [];
  let previousNet = positions.get(firstDate)!.netCents;
  for (const { month, asOf } of spans) {
    const { assetsCents, debtsCents, netCents } = positions.get(asOf)!;
    history.push({ month, asOf, assetsCents, debtsCents, netCents, changeCents: netCents - previousNet });
    previousNet = netCents;
  }
  return history;
}
