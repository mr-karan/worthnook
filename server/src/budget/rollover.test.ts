import { expect, test } from "vitest";

import { type CardSpend, type MonthMap, rollEnvelopes } from "./rollover.ts";

const monthMap = (entries: Record<string, number>): MonthMap => new Map(Object.entries(entries));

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

test("credit overspending is split across cards by their spend, and the parts add up", () => {
  const cards = new Map<string, CardSpend>([
    ["icici", { grossCents: 200, netCents: 200 }],
    ["hdfc", { grossCents: 100, netCents: 100 }],
  ]);
  const rolled = rollEnvelopes(input({
    paymentCategories: new Map([["pay-icici", "icici"], ["pay-hdfc", "hdfc"]]),
    activity: new Map([["food", monthMap({ "2026-07": -300 })]]),
    assigned: new Map([["food", monthMap({ "2026-07": 200 })]]),
    cardSpend: new Map([["food", new Map([["2026-07", cards]])]]),
  }));
  expect(rolled.envelopes.get("food")?.creditOverspentCents).toBe(100);
  expect(rolled.creditOverspentCents).toBe(100);
  const icici = rolled.envelopes.get("pay-icici")?.availableCents ?? 0;
  const hdfc = rolled.envelopes.get("pay-hdfc")?.availableCents ?? 0;
  expect(icici + hdfc).toBe(200);
  expect(icici).toBe(133);
});

test.each([[["hdfc", "icici"]], [["icici", "hdfc"]]])("cards that spent the same share a remainder the same way in any order (%s)", (order) => {
  const rolled = rollEnvelopes(input({
    paymentCategories: new Map([["pay-icici", "icici"], ["pay-hdfc", "hdfc"]]),
    activity: new Map([["food", monthMap({ "2026-07": -200 })]]),
    assigned: new Map([["food", monthMap({ "2026-07": 199 })]]),
    cardSpend: new Map([["food", new Map([["2026-07", new Map(order.map(card => [card, { grossCents: 100, netCents: 100 }]))]])]]),
  }));
  expect(rolled.envelopes.get("pay-hdfc")?.availableCents).toBe(99);
  expect(rolled.envelopes.get("pay-icici")?.availableCents).toBe(100);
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
  const cards = new Map<string, CardSpend>([["icici", { grossCents: 0, netCents: -50 }]]);
  const rolled = rollEnvelopes(input({
    assigned: new Map([["food", monthMap({ "2026-07": -100 })]]),
    activity: new Map([["food", monthMap({ "2026-07": 50 })]]),
    cardSpend: new Map([["food", new Map([["2026-07", cards]])]]),
  }));
  expect(rolled.envelopes.get("food")).toMatchObject({ availableCents: -50, cashOverspentCents: 50, creditOverspentCents: 0 });
});
