import { and, asc, eq, gte, lte } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { addMonths } from "../time.ts";
import { CARD_COST_KINDS, classifyCardCharge, isCardCostKind, type CardCostKind } from "../transactions/card_charges.ts";
import { isOrdinaryFlow } from "../transactions/predicates.ts";

export type CostsByKind = Record<CardCostKind, number>;

export interface CostTotals {
  /** Positive is money the cards charged; a reversal reduces it. */
  byKind: CostsByKind;
  totalCents: number;
}

export interface CardCostsReport extends CostTotals {
  startDate: string;
  endDate: string;
  /** Every calendar month in the window, oldest first, empty ones included. */
  months: Array<CostTotals & { month: string }>;
  /** Cards that hold a cost in the window, in account order. */
  cards: Array<CostTotals & { accountId: string; name: string }>;
}

function emptyTotals(): CostTotals {
  return { byKind: Object.fromEntries(CARD_COST_KINDS.map((kind) => [kind, 0])) as CostsByKind, totalCents: 0 };
}

function add(totals: CostTotals, kind: CardCostKind, cents: number): void {
  totals.byKind[kind] += cents;
  totals.totalCents += cents;
}

/** Issuer charges on card rows, read from narration by the card-charge classifier, in plan currency. */
export function cardCosts(db: Db, startDate: string, endDate: string): CardCostsReport {
  const rows = db.select({
    accountId: transactions.accountId,
    accountName: accounts.name,
    date: transactions.date,
    payeeName: transactions.payeeName,
    notes: transactions.notes,
    amountCents: transactions.amountCents,
    planAmountCents: transactions.planAmountCents,
  }).from(transactions)
    .innerJoin(accounts, eq(accounts.id, transactions.accountId))
    .where(and(
      eq(accounts.kind, "credit_card"),
      gte(transactions.date, startDate),
      lte(transactions.date, endDate),
      isOrdinaryFlow(),
    ))
    .orderBy(asc(accounts.sortOrder), asc(accounts.name), asc(transactions.accountId))
    .all();

  const report: CardCostsReport = { startDate, endDate, ...emptyTotals(), months: [], cards: [] };
  const months = new Map<string, CardCostsReport["months"][number]>();
  for (let month = startDate.slice(0, 7); month <= endDate.slice(0, 7); month = addMonths(month, 1)) {
    const entry = { month, ...emptyTotals() };
    months.set(month, entry);
    report.months.push(entry);
  }
  const cards = new Map<string, CardCostsReport["cards"][number]>();
  for (const row of rows) {
    const kind = classifyCardCharge({ ...row, accountKind: "credit_card" });
    if (!isCardCostKind(kind)) continue;
    const cents = -row.planAmountCents;
    let card = cards.get(row.accountId);
    if (!card) {
      card = { accountId: row.accountId, name: row.accountName, ...emptyTotals() };
      cards.set(row.accountId, card);
      report.cards.push(card);
    }
    add(report, kind, cents);
    add(card, kind, cents);
    add(months.get(row.date.slice(0, 7))!, kind, cents);
  }
  return report;
}
