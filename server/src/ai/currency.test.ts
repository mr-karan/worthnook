import { expect, test } from "vitest";

import { assertHomeCurrency, normalizeCurrency, UnsupportedForeignCurrencyError } from "./currency.ts";

const home = "INR";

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
  expect(() => assertHomeCurrency(null, home)).not.toThrow();
  expect(() => assertHomeCurrency("INR", home)).not.toThrow();
});

test("assertHomeCurrency rejects a real foreign code", () => {
  expect(() => assertHomeCurrency("USD", home)).toThrow(UnsupportedForeignCurrencyError);
});

test("assertHomeCurrency rejects a malformed nonempty currency instead of treating it as home", () => {
  expect(() => assertHomeCurrency(normalizeCurrency("$"), home)).toThrow(
    UnsupportedForeignCurrencyError,
  );
  expect(() => assertHomeCurrency(normalizeCurrency("US Dollars"), home)).toThrow(
    /US DOLLARS/,
  );
});
