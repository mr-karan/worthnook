import { expect, test } from "vitest";

import { type CardCharge, type CardSpend, type MonthMap, rollEnvelopes } from "./rollover.ts";

const monthMap = (entries: Record<string, number>): MonthMap => new Map(Object.entries(entries));

/** One card's month in a category. A positive amount is a charge, a negative one a refund. */
function spend(...rows: [id: string, date: string, cents: number, occurredAt?: number][]): CardSpend {
  const charges = rows.flatMap(([id, date, cents, occurredAt = null]): CardCharge[] => cents > 0 ? [{ id, date, cents, occurredAt }] : []);
  return { grossCents: charges.reduce((sum, c) => sum + c.cents, 0), netCents: rows.reduce((sum, row) => sum + row[2], 0), charges };
}

/** What each card's envelope holds after a month of spending in one category with `assigned` in it. */
function setAside(assigned: number, cards: Record<string, CardSpend>, cash = 0) {
  const net = Object.values(cards).reduce((sum, card) => sum + card.netCents, 0);
  const rolled = rollEnvelopes(input({
    paymentCategories: new Map(Object.keys(cards).map(card => [`pay-${card}`, card])),
    assigned: new Map([["food", monthMap({ "2026-07": assigned })]]),
    activity: new Map([["food", monthMap({ "2026-07": -net - cash })]]),
    cashSpend: new Map([["food", monthMap({ "2026-07": cash })]]),
    cardSpend: new Map([["food", new Map([["2026-07", new Map(Object.entries(cards))]])]]),
  }));
  return Object.fromEntries(Object.keys(cards).map(card => [card, rolled.envelopes.get(`pay-${card}`)!.availableCents]));
}

function input(over: Partial<Parameters<typeof rollEnvelopes>[0]> = {}) {
  return {
    months: ["2026-07"],
    categoryIds: ["food"],
    paymentCategories: new Map<string, string>(),
    assigned: new Map<string, MonthMap>(),
    activity: new Map<string, MonthMap>(),
    cashSpend: new Map<string, MonthMap>(),
    cardSpend: new Map<string, Map<string, Map<string, CardSpend>>>(),
    payments: new Map<string, MonthMap>(),
    ...over,
  };
}

test("a positive balance carries forward and a negative one resets", () => {
  const rolled = rollEnvelopes(input({
    months: ["2026-06", "2026-07", "2026-08"],
    categoryIds: ["food", "fuel"],
    assigned: new Map([["food", monthMap({ "2026-06": 500 })], ["fuel", monthMap({ "2026-06": 100 })]]),
    activity: new Map([["fuel", monthMap({ "2026-07": -300 })]]),
    cashSpend: new Map([["fuel", monthMap({ "2026-07": 300 })]]),
  }));
  expect(rolled.envelopes.get("food")?.availableCents).toBe(500);
  expect(rolled.envelopes.get("fuel")?.availableCents).toBe(0);
});

test("an earlier charge keeps its money when a later one on another card overspends", () => {
  expect(setAside(500, { amex: spend(["a", "2026-07-01", 500]), visa: spend(["v", "2026-07-05", 1500]) })).toEqual({ amex: 500, visa: 0 });
  // The other way round, the later charge is still the one left as debt.
  expect(setAside(500, { amex: spend(["a", "2026-07-05", 500]), visa: spend(["v", "2026-07-01", 1500]) })).toEqual({ amex: 0, visa: 500 });
  // One charge can be part paid for.
  expect(setAside(1200, { amex: spend(["a", "2026-07-01", 500]), visa: spend(["v", "2026-07-05", 1500]) })).toEqual({ amex: 500, visa: 700 });
});

test("overspending is counted against cash before any card, whatever the dates", () => {
  expect(setAside(1500, { amex: spend(["a", "2026-07-01", 500]), visa: spend(["v", "2026-07-05", 1500]) }, 800)).toEqual({ amex: 500, visa: 1000 });
});

test("a refund cancels charges on its own card first", () => {
  // Visa's charge came back in full, so nothing on Visa can be debt.
  expect(setAside(500, { amex: spend(["a", "2026-07-01", 1000]), visa: spend(["v", "2026-07-02", 1000], ["r", "2026-07-03", -1000]) })).toEqual({ amex: 500, visa: 0 });
  expect(setAside(500, { amex: spend(["a", "2026-07-01", 500], ["r", "2026-07-09", -200]), visa: spend(["v", "2026-07-05", 1500]) })).toEqual({ amex: 300, visa: 200 });
});

test("same-day charges go by time, then ID, and never by the order they were saved in", () => {
  const day = "2026-07-05";
  expect(setAside(100, { amex: spend(["a", day, 100, 2000]), visa: spend(["v", day, 100, 1000]) })).toEqual({ amex: 0, visa: 100 });
  // A charge without a time counts as earlier than one with a time.
  expect(setAside(100, { amex: spend(["a", day, 100, 2000]), visa: spend(["v", day, 100]) })).toEqual({ amex: 0, visa: 100 });
  expect(setAside(100, { amex: spend(["a", day, 100]), visa: spend(["v", day, 100]) })).toEqual({ amex: 100, visa: 0 });
  expect(setAside(100, { visa: spend(["v", day, 100]), amex: spend(["a", day, 100]) })).toEqual({ amex: 100, visa: 0 });
});

test("a negative assignment can leave refunded charges as debt too, and the parts still add up", () => {
  const cards = { amex: spend(["a", "2026-07-01", 300], ["r", "2026-07-02", -300]), visa: spend(["v", "2026-07-03", 100]) };
  expect(setAside(-200, cards)).toEqual({ amex: -200, visa: 0 });
});

test("paying a card beyond its envelope is cash overspending on that envelope", () => {
  const rolled = rollEnvelopes(input({
    categoryIds: [],
    paymentCategories: new Map([["pay-icici", "icici"]]),
    payments: new Map([["icici", monthMap({ "2026-07": 500 })]]),
  }));
  expect(rolled.envelopes.get("pay-icici")).toMatchObject({ availableCents: -500, cashOverspentCents: 500, creditOverspentCents: 0 });
});

test("a deficit from a negative assignment is cash, not card debt", () => {
  const cards = new Map<string, CardSpend>([["icici", spend(["r", "2026-07-01", -50])]]);
  const rolled = rollEnvelopes(input({
    assigned: new Map([["food", monthMap({ "2026-07": -100 })]]),
    activity: new Map([["food", monthMap({ "2026-07": 50 })]]),
    cardSpend: new Map([["food", new Map([["2026-07", cards]])]]),
  }));
  expect(rolled.envelopes.get("food")).toMatchObject({ availableCents: -50, cashOverspentCents: 50, creditOverspentCents: 0 });
});

// Which card owes the debt is the only thing that may depend on the cards: a ledger with one card has no split at all.
test("on random ledgers, splitting spending over cards moves neither a category nor the total set aside, and depends on no order", () => {
  let seed = 7;
  const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const shuffled = <T,>(items: T[]) => items.map(item => [next(), item] as const).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
  type Row = { id: string; category: string; card: string | null; month: string; day: number; time: number | null; cents: number };
  const months = ["2026-05", "2026-06", "2026-07"], categoryIds = ["food", "fuel"], cards = ["amex", "visa", "zed"];
  const total = (map: Map<string, MonthMap>, key: string, month: string, cents: number) => {
    const byMonth = map.get(key) ?? new Map<string, number>();
    map.set(key, byMonth.set(month, (byMonth.get(month) ?? 0) + cents));
  };
  const roll = (rows: Row[], assigned: Map<string, MonthMap>, through: number, cardOf: (card: string) => string) => {
    const names = [...new Set(cards.map(cardOf))];
    const at = { activity: new Map<string, MonthMap>(), cashSpend: new Map<string, MonthMap>() };
    const cardSpend = new Map<string, Map<string, Map<string, CardSpend>>>();
    for (const { id, category, card, month, day, time, cents } of rows) {
      total(at.activity, category, month, -cents);
      if (card === null) { if (cents > 0) total(at.cashSpend, category, month, cents); continue; }
      const byMonth = cardSpend.get(category) ?? new Map<string, Map<string, CardSpend>>();
      cardSpend.set(category, byMonth);
      const byCard = byMonth.get(month) ?? new Map<string, CardSpend>();
      byMonth.set(month, byCard);
      const old = byCard.get(cardOf(card)) ?? { grossCents: 0, netCents: 0, charges: [] };
      byCard.set(cardOf(card), { grossCents: old.grossCents + Math.max(0, cents), netCents: old.netCents + cents,
        charges: cents > 0 ? [...old.charges, { id, date: `${month}-${String(day).padStart(2, "0")}`, occurredAt: time, cents }] : old.charges });
    }
    const result = rollEnvelopes({ ...at, payments: new Map(), months: months.slice(0, through), categoryIds, assigned, cardSpend,
      paymentCategories: new Map(names.map(card => [`pay-${card}`, card])) });
    const figures = categoryIds.map(id => result.envelopes.get(id));
    const held = names.map(card => result.envelopes.get(`pay-${card}`)!.availableCents);
    return { figures, credit: result.creditOverspentCents, held, heldTotal: held.reduce((sum, cents) => sum + cents, 0) };
  };
  for (let round = 0; round < 400; round++) {
    const rows = Array.from({ length: int(3, 25) }, (_, i): Row => ({ id: `t${i}`, category: categoryIds[int(0, 1)]!, card: int(0, 3) ? cards[int(0, 2)]! : null,
      month: months[int(0, 2)]!, day: int(1, 6), time: int(0, 1) ? int(1, 3) : null, cents: int(0, 4) ? int(1, 900) : -int(1, 900) }));
    const assigned = new Map(categoryIds.map(id => [id, monthMap(Object.fromEntries(months.map(month => [month, int(-200, 2000)])))]));
    let red = false;
    for (let through = 1; through <= months.length; through++) {
      const split = roll(rows, assigned, through, card => card);
      expect(roll(shuffled(rows), assigned, through, card => card)).toEqual(split);
      const one = roll(rows, assigned, through, () => "all");
      expect([split.figures, split.credit]).toEqual([one.figures, one.credit]);
      // Ready to Assign is cash less these figures. Each envelope that ends a month below zero resets on its own, so totals match until one has.
      if (!red) expect(split.heldTotal).toBe(one.heldTotal);
      red ||= [...split.held, ...one.held].some(cents => cents < 0);
    }
  }
});
