import { sql } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { dayDiff } from "../time.ts";
import { isOrdinaryFlow } from "../transactions/predicates.ts";

// FIFO over on-budget cash; card purchases spend no cash but paying the card does, so a cash to card transfer is an outflow.

export interface AgeOfMoney {
  days: number | null;
}

// Rows dated after `today` are ignored so a scheduled or misdated row cannot skew it. Null when no outflow was fully covered.
export function computeAgeOfMoney(db: Db, today: string): AgeOfMoney {
  return { days: ageOfMoneyAt(db, [today]).get(today) ?? null };
}

/** Age of money as of each date from one FIFO pass: the queue is causal, so a later date only adds rows. */
export function ageOfMoneyAt(db: Db, asOfDates: readonly string[]): Map<string, number | null> {
  const pending = [...new Set(asOfDates)].sort();
  const result = new Map<string, number | null>();
  if (pending.length === 0) return result;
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
        AND ${transactions.date} <= ${pending.at(-1)}
        AND (${isOrdinaryFlow()} OR (
          ${transactions.planAmountCents} < 0
          AND ${transactions.transferAccountId} IN (SELECT id FROM accounts WHERE kind = 'credit_card')
        ))`,
    )
    .orderBy(transactions.date, transactions.createdAt, transactions.id)
    .all();

  const queue: { date: string; remaining: number }[] = [];
  let head = 0;
  const coveredAges: number[] = [];
  const snapshot = (): number | null => {
    if (coveredAges.length < 1) return null;
    const last = coveredAges.slice(-10);
    return Math.round(last.reduce((total, age) => total + age, 0) / last.length);
  };

  let next = 0;
  for (const row of rows) {
    while (next < pending.length && pending[next]! < row.date) result.set(pending[next++]!, snapshot());
    if (row.amountCents > 0) {
      queue.push({ date: row.date, remaining: row.amountCents });
      continue;
    }
    let need = -row.amountCents;
    let weightedDays = 0;
    let consumed = 0;
    while (need > 0 && head < queue.length) {
      const batch = queue[head]!;
      const take = Math.min(need, batch.remaining);
      weightedDays += dayDiff(row.date, batch.date) * take;
      consumed += take;
      batch.remaining -= take;
      need -= take;
      if (batch.remaining === 0) head++;
    }
    if (need === 0 && consumed > 0) {
      coveredAges.push(weightedDays / consumed);
    }
  }
  while (next < pending.length) result.set(pending[next++]!, snapshot());
  return result;
}
