import { sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { dayDiff } from "../time.ts";
import { isOrdinaryFlow } from "../transactions/predicates.ts";

// FIFO over on-budget cash: each outflow spends the oldest inflow first, and Age of Money averages the last 10 covered outflows.
// Card purchases do not spend cash, paying the card does, so a cash to card transfer counts as an outflow.

export interface AgeOfMoney {
  days: number | null;
}

// Rows dated after `today` are ignored so a scheduled or misdated row cannot skew it. Null when no outflow was fully covered.
export function computeAgeOfMoney(db: Db, today: string): AgeOfMoney {

  const rows = db
    .select({
      date: transactions.date,
      amountCents: transactions.planAmountCents,
    })
    .from(transactions)
    .innerJoin(accounts, sql`${transactions.accountId} = ${accounts.id}`)
    .where(
      sql`${accounts.onBudget} = 1
        AND ${accounts.kind} <> 'credit_card'
        AND ${transactions.planAmountCents} <> 0
        AND ${transactions.date} <= ${today}
        AND (${isOrdinaryFlow()} OR (
          ${transactions.planAmountCents} < 0
          AND ${transactions.transferAccountId} IN (SELECT id FROM accounts WHERE kind = 'credit_card')
        ))`,
    )
    .orderBy(transactions.date, transactions.createdAt, transactions.id)
    .all();

  const queue: { date: string; remaining: number }[] = [];
  const coveredAges: number[] = [];

  for (const row of rows) {
    if (row.amountCents > 0) {
      queue.push({ date: row.date, remaining: row.amountCents });
      continue;
    }
    let need = -row.amountCents;
    let weightedDays = 0;
    let consumed = 0;
    while (need > 0 && queue.length > 0) {
      const batch = queue[0]!;
      const take = Math.min(need, batch.remaining);
      weightedDays += dayDiff(row.date, batch.date) * take;
      consumed += take;
      batch.remaining -= take;
      need -= take;
      if (batch.remaining === 0) queue.shift();
    }
    // Only fully-covered outflows contribute to the metric.
    if (need === 0 && consumed > 0) {
      coveredAges.push(weightedDays / consumed);
    }
  }

  if (coveredAges.length < 1) return { days: null };
  const last = coveredAges.slice(-10);
  return { days: Math.round(last.reduce((total, age) => total + age, 0) / last.length) };
}
