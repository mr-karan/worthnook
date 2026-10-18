/**
 * Envelope rollover: only a positive Available carries forward; a negative one resets to zero next month.
 * - Cash overspending comes out of Ready to Assign, because that cash is gone.
 * - Credit overspending stays card debt and never reaches the payment envelope, which holds only money set aside.
 * A mixed deficit counts cash first, then card; any remainder is cash.
 */

export type MonthMap = Map<string, number>;

export interface CardSpend {
  grossCents: number;
  /** Spending minus refunds, positive when money left. */
  netCents: number;
}

export interface RolloverInput {
  /** Ascending, fresh-start month to plan month. */
  months: string[];
  categoryIds: string[];
  /** Card payment envelopes: payment category id -> card account id. */
  paymentCategories: Map<string, string>;
  assigned: Map<string, MonthMap>;
  /** Spending negative. */
  activity: Map<string, MonthMap>;
  /** Gross spending from non-card accounts, positive. */
  cashSpend: Map<string, MonthMap>;
  cardSpend: Map<string, Map<string, Map<string, CardSpend>>>;
  /** Positive. */
  payments: Map<string, MonthMap>;
}

export interface EnvelopeMonth {
  assignedCents: number;
  activityCents: number;
  availableCents: number;
  cashOverspentCents: number;
  creditOverspentCents: number;
}

export interface RolloverResult {
  envelopes: Map<string, EnvelopeMonth>;
  /** Plan month only; it is added back to Ready to Assign. */
  creditOverspentCents: number;
}

const at = (map: Map<string, MonthMap> | undefined, key: string, month: string) =>
  map?.get(key)?.get(month) ?? 0;

/** The rounding remainder goes to the largest spender so the parts add up. */
function allocate(cents: number, cards: Map<string, CardSpend>): Map<string, number> {
  const shares = new Map<string, number>();
  const gross = [...cards.values()].reduce((sum, card) => sum + card.grossCents, 0);
  if (cents === 0 || gross === 0) return shares;
  let given = 0;
  let largest: string | null = null;
  for (const [card, spend] of cards) {
    const share = Math.floor((cents * spend.grossCents) / gross);
    shares.set(card, share);
    given += share;
    if (largest === null || spend.grossCents > (cards.get(largest)?.grossCents ?? 0)) largest = card;
  }
  if (largest !== null) shares.set(largest, (shares.get(largest) ?? 0) + cents - given);
  return shares;
}

function overspending(available: number, cashSpend: number, cardGross: number) {
  const over = Math.max(0, -available);
  const credit = Math.min(Math.max(0, over - cashSpend), cardGross);
  return { cash: over - credit, credit };
}

export function rollEnvelopes(input: RolloverInput): RolloverResult {
  const carry = new Map<string, number>();
  let last = new Map<string, EnvelopeMonth>();
  let lastCredit = 0;

  for (const month of input.months) {
    const current = new Map<string, EnvelopeMonth>();
    const creditByCard = new Map<string, number>();
    let monthCredit = 0;

    for (const id of input.categoryIds) {
      const assignedCents = at(input.assigned, id, month);
      const activityCents = at(input.activity, id, month);
      const availableCents = (carry.get(id) ?? 0) + assignedCents + activityCents;
      const cards = input.cardSpend.get(id)?.get(month) ?? new Map<string, CardSpend>();
      const cardGross = [...cards.values()].reduce((sum, card) => sum + card.grossCents, 0);
      const over = overspending(availableCents, at(input.cashSpend, id, month), cardGross);
      for (const [card, share] of allocate(over.credit, cards)) {
        creditByCard.set(card, (creditByCard.get(card) ?? 0) + share);
      }
      monthCredit += over.credit;
      current.set(id, { assignedCents, activityCents, availableCents, cashOverspentCents: over.cash, creditOverspentCents: over.credit });
    }

    for (const [id, card] of input.paymentCategories) {
      let spent = 0;
      for (const byMonth of input.cardSpend.values()) spent += byMonth.get(month)?.get(card)?.netCents ?? 0;
      const activityCents = spent - (creditByCard.get(card) ?? 0) - at(input.payments, card, month);
      const assignedCents = at(input.assigned, id, month);
      const availableCents = (carry.get(id) ?? 0) + assignedCents + activityCents;
      // Negative only when more was paid than set aside: cash leaving without a job.
      current.set(id, {
        assignedCents, activityCents, availableCents,
        cashOverspentCents: Math.max(0, -availableCents), creditOverspentCents: 0,
      });
    }

    for (const [id, envelope] of current) carry.set(id, Math.max(0, envelope.availableCents));
    last = current;
    lastCredit = monthCredit;
  }
  return { envelopes: last, creditOverspentCents: lastCredit };
}
