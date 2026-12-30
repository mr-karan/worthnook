// Only a positive Available carries forward; cash overspending leaves Ready to Assign, card overspending stays card debt, and a mixed deficit counts cash first.
// Between cards, the latest charges are the ones left as debt.

export type MonthMap = Map<string, number>;

export interface CardCharge {
  id: string;
  date: string;
  /** Epoch ms, or null when nobody recorded the time. */
  occurredAt: number | null;
  /** Positive. */
  cents: number;
}

export interface CardSpend {
  grossCents: number;
  /** Spending minus refunds, positive when money left. */
  netCents: number;
  /** In any order. They add up to `grossCents`. */
  charges: CardCharge[];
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

/** Same-day charges without a time come first, then by time, as Activity lists them. The ID settles the rest, so the order rows were saved in never matters. */
function latestFirst(a: CardCharge, b: CardCharge) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  if (a.occurredAt !== b.occurredAt) return (b.occurredAt ?? -Infinity) - (a.occurredAt ?? -Infinity);
  return a.id < b.id ? 1 : -1;
}

/**
 * The category's money paid for the earliest charges, so the latest ones are the debt. A refund first cancels the latest charges on its own card.
 * Refunded charges take a share only when a negative assignment leaves more overspending than the other charges hold.
 */
function allocate(cents: number, cards: Map<string, CardSpend>): Map<string, number> {
  const shares = new Map<string, number>();
  if (cents === 0) return shares;
  const spent = [...cards].filter(([, spend]) => spend.grossCents > 0);
  if (spent.length === 1) return shares.set(spent[0]![0], cents);
  const kept: (CardCharge & { card: string })[] = [];
  const refunded: typeof kept = [];
  for (const [card, { grossCents, netCents, charges }] of spent) {
    let refund = grossCents - netCents;
    for (const charge of charges.toSorted(latestFirst)) {
      const back = Math.min(refund, charge.cents);
      refund -= back;
      if (back > 0) refunded.push({ ...charge, card, cents: back });
      if (back < charge.cents) kept.push({ ...charge, card, cents: charge.cents - back });
    }
  }
  let left = cents;
  for (const charge of [...kept.sort(latestFirst), ...refunded.sort(latestFirst)]) {
    const share = Math.min(left, charge.cents);
    if (share === 0) break;
    shares.set(charge.card, (shares.get(charge.card) ?? 0) + share);
    left -= share;
  }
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
      let cardGross = 0;
      for (const card of cards.values()) cardGross += card.grossCents;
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
