import { and, asc, eq, inArray } from "drizzle-orm";

import { withBalances } from "../accounts/balances.ts";
import { accountGroup } from "../accounts/kinds.ts";
import type { Db } from "../db/index.ts";
import { accounts } from "../db/schema.ts";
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
  // A debt account in credit (a card overpaid) is money held, so debtsCents never holds a credit.
  const balances = withBalances(db, rows, throughDate)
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
  const history: NetPositionMonth[] = [];
  let previousNet = positionOf(db, rows, monthWindow(addMonths(endMonth, -months), startDay).endDate).netCents;
  for (let offset = months - 1; offset >= 0; offset--) {
    const month = addMonths(endMonth, -offset);
    const isCurrent = month === currentMonth;
    const endDate = monthWindow(month, startDay).endDate;
    const { assetsCents, debtsCents, netCents } = positionOf(db, rows, isCurrent ? today : endDate);
    history.push({ month, asOf: isCurrent ? today : endDate, assetsCents, debtsCents, netCents, changeCents: netCents - previousNet });
    previousNet = netCents;
  }
  return history;
}
