import { expect, test } from "vitest";

import { assertHomeCurrency, normalizeCurrency, UnsupportedForeignCurrencyError } from "./currency.ts";

const cfg = { defaultCurrency: "INR" };

test("unstated currency (nullish/empty) normalizes to null", () => {
  expect(normalizeCurrency(null)).toBeNull();
  expect(normalizeCurrency(undefined)).toBeNull();
  expect(normalizeCurrency("")).toBeNull();
  expect(normalizeCurrency("   ")).toBeNull();
});

test("a real ISO code is trimmed and uppercased", () => {
  expect(normalizeCurrency(" inr ")).toBe("INR");
  expect(normalizeCurrency("usd")).toBe("USD");
});

test("a malformed nonempty currency does not collapse to null", () => {
  expect(normalizeCurrency("$")).toBe("$");
  expect(normalizeCurrency("US Dollars")).toBe("US DOLLARS");
  expect(normalizeCurrency("XXXX")).toBe("XXXX");
});

test("assertHomeCurrency passes null (unstated) and the home code through", () => {
  expect(() => assertHomeCurrency(null, cfg)).not.toThrow();
  expect(() => assertHomeCurrency("INR", cfg)).not.toThrow();
});

test("assertHomeCurrency rejects a real foreign code", () => {
  expect(() => assertHomeCurrency("USD", cfg)).toThrow(UnsupportedForeignCurrencyError);
});

test("assertHomeCurrency rejects a malformed nonempty currency instead of treating it as home", () => {
  expect(() => assertHomeCurrency(normalizeCurrency("$"), cfg)).toThrow(
    UnsupportedForeignCurrencyError,
  );
  expect(() => assertHomeCurrency(normalizeCurrency("US Dollars"), cfg)).toThrow(
    /US DOLLARS/,
  );
});
