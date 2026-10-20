import { and, asc, desc, eq, gte, isNotNull, lt, lte } from "drizzle-orm";

import type { Db } from "../db/index.ts";
import { accounts, transactions } from "../db/schema.ts";
import { classifyCardCharge } from "../transactions/card_charges.ts";
import { isOrdinaryFlow } from "../transactions/predicates.ts";

export interface FrozenCard {
  accountId: string;
  name: string;
  since: string;
  /** Purchases from since through asOf, in plan currency. EMI, interest and fee rows are the issuer's, not new use. */
  newCharges: { count: number; cents: number; latestDate: string | null };
}

export function frozenCards(db: Db, asOf: string): FrozenCard[] {
  const cards = db.select({ id: accounts.id, name: accounts.name, since: accounts.frozenSince }).from(accounts)
    .where(and(eq(accounts.kind, "credit_card"), eq(accounts.archived, false), isNotNull(accounts.frozenSince)))
    .orderBy(asc(accounts.sortOrder), asc(accounts.name))
    .all()
    .flatMap((card) => card.since === null ? [] : [{ ...card, since: card.since }]);
  return cards.map(({ id, name, since }) => {
    const rows = db.select({
      date: transactions.date,
      payeeName: transactions.payeeName,
      notes: transactions.notes,
      amountCents: transactions.amountCents,
      planAmountCents: transactions.planAmountCents,
    }).from(transactions)
      .where(and(
        eq(transactions.accountId, id),
        gte(transactions.date, since),
        lte(transactions.date, asOf),
        lt(transactions.amountCents, 0),
        isOrdinaryFlow(),
      ))
      .orderBy(desc(transactions.date))
      .all()
      .filter((row) => classifyCardCharge({ ...row, accountKind: "credit_card" }) === null);
    return {
      accountId: id,
      name,
      since,
      newCharges: {
        count: rows.length,
        cents: rows.reduce((sum, row) => sum - row.planAmountCents, 0),
        latestDate: rows[0]?.date ?? null,
      },
    };
  });
}
