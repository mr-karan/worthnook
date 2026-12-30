import { createHash } from "node:crypto";
import { and, desc, eq, gt, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";

import { insertAdjustment } from "../accounts/adjustment.ts";
import { withBalances } from "../accounts/balances.ts";
import { billLedger, currentCycle, dueAt, stepDue } from "../bills/schedule.ts";
import type { Db } from "../db/index.ts";
import { accounts, recurrences, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { householdToday } from "../ledger/settings.ts";
import { addDays, dayDiff, nowMs } from "../time.ts";
import { activityBucket } from "../transactions/activity_metrics.ts";
import { normalizePayeeKey } from "../transactions/payee_memory.ts";
import { type DbOrTx, recordChange } from "./command.ts";

const rowFields = {
  id: transactions.id, date: transactions.date, amountCents: transactions.amountCents,
  payee: transactions.payeeName, other: accounts.name,
};

function label(row: { payee: string | null; other: string | null; amountCents: number }) {
  if (row.other) return (row.amountCents < 0 ? "To " : "From ") + row.other;
  return row.payee || (row.amountCents < 0 ? "Expense" : "Deposit");
}

interface Event {
  id: string;
  kind: "transaction" | "bill" | "income" | "transfer";
  date: string;
  accountId: string;
  name: string;
  amountCents: number;
}

export function cashFlow(db: DbOrTx, today: string, through: string, accountId?: string, skipIncome?: string) {
  const active = db.select().from(accounts).where(and(eq(accounts.archived, false),
    accountId ? eq(accounts.id, accountId) : undefined)).orderBy(accounts.sortOrder, accounts.name).all();
  if (accountId && !active.length) throw new DomainError("Active account not found.", 404, "account_not_found");
  const balances = withBalances(db, active, today).map(({ id, name, kind, balanceCents }) => ({ id, name, kind, balanceCents }));
  const projected = new Map(balances.map(a => [a.id, a.balanceCents]));
  const withoutIncome = new Map(projected);
  const ids = [...projected.keys()];
  const schedules = db.select().from(recurrences).where(and(eq(recurrences.active, true), inArray(recurrences.accountId, ids))).all();
  const inflows = schedules.filter(s => s.amountCents > 0 && s.nextDueDate <= through);
  const earliest = inflows.map(s => stepDue(s, s.nextDueDate, currentCycle(s, today) - 1)).sort()[0] ?? today;
  const rows = db.select({
    ...rowFields, accountId: transactions.accountId, recurrenceId: transactions.recurrenceId, bucket: activityBucket,
  }).from(transactions)
    .leftJoin(accounts, eq(accounts.id, transactions.transferAccountId))
    .where(and(inArray(transactions.accountId, ids), lte(transactions.date, through),
      or(gt(transactions.date, today), and(gt(transactions.date, earliest), gt(transactions.amountCents, 0))))).all();
  const events: Event[] = [];
  const booked = new Map<string, string[]>();
  const depositKey = (id: string, amount: number, name: string | null) =>
    JSON.stringify([id, amount, normalizePayeeKey(name)]);
  for (const row of rows) {
    const { id, accountId, date, amountCents } = row;
    const kind = row.other ? "transfer" : row.bucket === "income" && amountCents > 0 ? "income" : "transaction";
    if (kind === "income" && !row.recurrenceId) {
      const key = depositKey(accountId, amountCents, row.payee);
      const dates = booked.get(key) ?? [];
      dates.push(date);
      booked.set(key, dates);
    }
    if (date > today) events.push({ id, kind, accountId, date, amountCents, name: label(row) });
  }
  // Match through the projection date so an already entered future expense appears only once.
  const { open } = billLedger(db, through, through, schedules.filter(s => s.amountCents < 0));
  for (const { bill, dueDate } of open) {
    events.push({ id: bill.id, kind: "bill", accountId: bill.accountId, name: bill.name, date: dueDate, amountCents: bill.amountCents });
  }
  for (const source of inflows) {
    const { id, accountId, amountCents, name } = source;
    const deposits = booked.get(depositKey(accountId, amountCents, source.payeeName ?? name)) ?? [];
    const cycleDate = (cycle: number) => cycle === 0 ? source.nextDueDate : stepDue(source, source.nextDueDate, cycle);
    for (let i = currentCycle(source, today); ; i++) {
      const date = dueAt(source, i);
      if (date === null || date > through) break;
      if (date < today) continue;
      // Credit an early or late deposit once, against the closest payday. Midpoint ties go to the later cycle.
      const from = addDays(date, -Math.floor(dayDiff(date, cycleDate(i - 1)) / 2));
      const until = addDays(date, Math.ceil(dayDiff(cycleDate(i + 1), date) / 2));
      const match = deposits.findIndex(d => d >= from && d < until);
      if (match !== -1) deposits.splice(match, 1);
      else events.push({ id, kind: "income", accountId, date, amountCents, name });
    }
  }
  const incomeKey = (row: Event) => row.kind === "income" ? row.id + ":" + row.date : undefined;
  if (skipIncome && !events.some(row => incomeKey(row) === skipIncome)) {
    throw new DomainError("This deposit is no longer in the forecast. Review the current dates.", 409, "stale_deposit");
  }
  // Debits clear first. A same-day deposit may not have arrived when a bill is collected.
  events.sort((a, b) => a.date.localeCompare(b.date) || a.amountCents - b.amountCents || a.id.localeCompare(b.id));
  return {
    today, through, accounts: balances,
    events: events.map(row => {
      const key = incomeKey(row);
      const skipped = key !== undefined && key === skipIncome;
      const projectedBalanceCents = projected.get(row.accountId)! + (skipped ? 0 : row.amountCents);
      const withoutIncomeCents = withoutIncome.get(row.accountId)! + (row.kind === "income" ? 0 : row.amountCents);
      if (!Number.isSafeInteger(projectedBalanceCents) || !Number.isSafeInteger(withoutIncomeCents)) {
        throw new DomainError("Projected balance exceeds the supported range.", 422, "balance_out_of_range");
      }
      projected.set(row.accountId, projectedBalanceCents);
      withoutIncome.set(row.accountId, withoutIncomeCents);
      return { ...row, incomeKey: key, ...(skipped && { skipped }), projectedBalanceCents, withoutIncomeCents };
    }),
  };
}

export function reviewAccount(db: DbOrTx, accountId: string) {
  const today = householdToday(db);
  const account = db.select().from(accounts).where(eq(accounts.id, accountId)).get();
  if (!account || account.archived) throw new DomainError("Active account not found.", 404, "account_not_found");
  const { balanceCents, clearedBalanceCents } = withBalances(db, [account], today)[0]!;
  const rows = db.select({ ...rowFields, cleared: transactions.cleared }).from(transactions)
    .leftJoin(accounts, eq(accounts.id, transactions.transferAccountId))
    .where(and(eq(transactions.accountId, accountId), lte(transactions.date, today),
      or(eq(transactions.cleared, false), gte(transactions.date, addDays(today, -29)))))
    .orderBy(transactions.cleared, desc(transactions.date), desc(transactions.createdAt), transactions.id).all();
  const entries = rows.map(row => ({ id: row.id, date: row.date, name: label(row), amountCents: row.amountCents, cleared: row.cleared }));
  const snapshot = { accountId, today, balanceCents, clearedBalanceCents, entries };
  const revision = createHash("sha256").update(JSON.stringify([account.name, account.kind, snapshot])).digest("hex");
  return { ...snapshot, revision };
}

export function reconcileAccount(db: Db, accountId: string, input: {
  revision: string; transactionIds: string[]; statementBalanceCents: number; adjustmentCents?: number;
}) {
  const { value, changeId } = recordChange(db, tx => {
    const review = reviewAccount(tx, accountId);
    if (input.revision !== review.revision) {
      throw new DomainError("This account changed. Refresh and check the entries again.", 409, "stale_review");
    }
    const selected = new Set(input.transactionIds);
    const changes = review.entries.filter(e => selected.has(e.id));
    if (input.transactionIds.length !== changes.length) {
      throw new DomainError("Choose each entry once from this account review.", 400, "invalid_selection");
    }
    const cleared = changes.reduce((sum, e) => sum + (e.cleared ? -1n : 1n) * BigInt(e.amountCents), BigInt(review.clearedBalanceCents) + BigInt(input.adjustmentCents ?? 0));
    if (cleared !== BigInt(input.statementBalanceCents)) {
      throw new DomainError("These entries don’t match the statement balance.", 409, "balance_mismatch");
    }
    if (changes.length) {
      tx.update(transactions).set({ cleared: sql`NOT ${transactions.cleared}`, reconciledAt: null, updatedAt: nowMs() })
        .where(and(eq(transactions.accountId, accountId), inArray(transactions.id, input.transactionIds))).run();
    }
    if (input.adjustmentCents) insertAdjustment(tx, accountId, input.adjustmentCents, review.today);
    // Every entry the balance counts, not only those ticked now. One marked before keeps its first date.
    tx.update(transactions).set({ reconciledAt: nowMs() })
      .where(and(eq(transactions.accountId, accountId), eq(transactions.cleared, true), isNull(transactions.reconciledAt), lte(transactions.date, review.today))).run();
    return { accountId, clearedBalanceCents: input.statementBalanceCents, changed: changes.length };
  });
  return { ...value, changeId };
}
