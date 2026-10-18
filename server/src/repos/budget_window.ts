import { sql } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { budgets } from "../db/schema.ts";
import { monthWindow } from "../month.ts";

export function budgetReadWindow(db: Db, month: string, startDay: number) {
  const earliest = db.select({ month: sql<string | null>`MIN(${budgets.month})` }).from(budgets).get()?.month;
  const budgetStartMonth = earliest && earliest <= month ? earliest : month;
  return { ...monthWindow(month, startDay), budgetStartMonth,
    freshStartDate: monthWindow(budgetStartMonth, startDay).startDate };
}
