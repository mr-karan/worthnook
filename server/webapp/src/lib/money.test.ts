import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  currencyMinorDigits,
  fmtCents,
  fmtOther,
  formatMajorUnits,
  formatMajorUnitsAt,
  knownCurrencyDigits,
  majorUnitErrorText,
  parseMajorUnits,
  parseMajorUnitsAt,
  readMajorUnits,
  readMajorUnitsAt,
  readMajorUnitsIn,
  resetActiveCurrencyMetadata,
  setActiveCurrencyMetadata,
  setCurrencyRegistry,
} from "./money";

beforeEach(() => setActiveCurrencyMetadata("INR", 2));
afterEach(resetActiveCurrencyMetadata);

describe("whole-unit money display", () => {
  test.each([
    [149, "₹1"], [150, "₹2"], [151, "₹2"],
    [-149, "-₹1"], [-150, "-₹2"], [-151, "-₹2"],
    [49, "₹0"], [50, "₹1"], [-50, "-₹1"], [0, "₹0"],
  ])("rounds %i minor units half-away-from-zero to %s", (value, expected) => {
    expect(fmtCents(value, { wholeUnits: true })).toBe(expected);
  });

  test("keeps exact fractions by default", () => {
    expect(fmtCents(23_337_549)).toBe("₹2,33,375.49");
    expect(fmtCents(23_337_549, { wholeUnits: true })).toBe("₹2,33,375");
    expect(fmtCents(23_337_550, { wholeUnits: true })).toBe("₹2,33,376");
    expect(formatMajorUnits(23_337_550)).toBe("233375.50");
  });

  test("uses zero-decimal currency minor units without division", () => {
    setActiveCurrencyMetadata("JPY", 0);
    expect(fmtCents(1_234, { wholeUnits: true })).toBe("¥1,234");
    expect(fmtCents(-1_234, { wholeUnits: true })).toBe("-¥1,234");
    expect(fmtCents(1_234)).toBe("¥1,234");
  });

  test("uses the household scale rather than an assumed two digits", () => {
    setActiveCurrencyMetadata("USD", 3);
    expect(fmtCents(1_499, { wholeUnits: true })).toBe("$1");
    expect(fmtCents(1_500, { wholeUnits: true })).toBe("$2");
    expect(fmtCents(-1_500, { wholeUnits: true })).toBe("-$2");
    expect(fmtCents(1_500)).toBe("$1.500");
  });
});

describe("major-unit money boundary", () => {
  test("parses active-currency values exactly without float rounding", () => {
    setActiveCurrencyMetadata("INR", 2);
    expect(parseMajorUnits("123456789.01")).toBe(12_345_678_901);
    expect(formatMajorUnits(12_345_678_901)).toBe("123456789.01");
  });

  test("rejects signs, junk, exponent notation, excess precision and unsafe values", () => {
    for (const value of ["-1", "+1", "1abc", "1e3", "1.001", "0", "90071992547410"]) {
      expect(parseMajorUnits(value)).toBeNull();
    }
    expect(parseMajorUnits("-1", { allowNegative: true })).toBe(-100);
    expect(parseMajorUnits("0", { allowZero: true })).toBe(0);
  });

  test("respects currencies without minor units", () => {
    setActiveCurrencyMetadata("JPY", 0);
    expect(currencyMinorDigits()).toBe(0);
    expect(parseMajorUnits("123")).toBe(123);
    expect(parseMajorUnits("123.0")).toBeNull();
    expect(formatMajorUnits(123)).toBe("123");
  });

  test("uses canonical household scale and blocks writes when metadata is absent or invalid", () => {
    resetActiveCurrencyMetadata();
    expect(parseMajorUnits("1.00")).toBeNull();

    expect(setActiveCurrencyMetadata("JPY", 0)).toBe(true);
    expect(currencyMinorDigits()).toBe(0);
    expect(parseMajorUnits("123")).toBe(123);

    expect(setActiveCurrencyMetadata("USD", 7)).toBe(false);
    expect(parseMajorUnits("1.00")).toBeNull();
  });
});

describe("money in another currency", () => {
  beforeEach(() => setCurrencyRegistry([{ code: "INR", minorDigits: 2 }, { code: "JPY", minorDigits: 0 }, { code: "KWD", minorDigits: 3 }]));

  test("formats and reads each currency at the scale the server froze for it", () => {
    expect(fmtOther(3500, "JPY")).toBe("¥3,500");
    expect(fmtOther(12_345, "KWD").replace(/\s/g, " ")).toBe("KWD 12.345");
    expect(fmtOther(4210, "USD", 2)).toBe("$42.10");
    expect(parseMajorUnitsAt("3500", 0)).toBe(3500);
    expect(parseMajorUnitsAt("35.5", 0)).toBeNull();
    expect(parseMajorUnitsAt("12.345", 3)).toBe(12_345);
    expect(formatMajorUnitsAt(12_345, "KWD")).toBe("12.345");
    expect(formatMajorUnitsAt(3500, "JPY")).toBe("3500");
  });

  test("a currency the ledger has not met is never formatted from a guessed scale", () => {
    expect(knownCurrencyDigits("THB")).toBeNull();
    expect(fmtOther(1234, "THB")).toBe("THB 1234");
    expect(formatMajorUnitsAt(1234, "THB")).toBe("");
  });

  test("the plan currency formatting does not move", () => {
    expect(fmtCents(1_982_00)).toBe("₹1,982.00");
    expect(currencyMinorDigits()).toBe(2);
  });
});

describe("typed amounts say why they are refused", () => {
  test("digit grouping commas read the Indian and the Western way", () => {
    expect(readMajorUnitsAt("1,00,000", 2)).toEqual({ ok: true, minor: 10_000_000 });
    expect(readMajorUnitsAt("10,00,000.50", 2)).toEqual({ ok: true, minor: 100_000_050 });
    expect(readMajorUnitsAt("100,000", 2)).toEqual({ ok: true, minor: 10_000_000 });
    expect(readMajorUnitsAt("1,234,567", 0)).toEqual({ ok: true, minor: 1_234_567 });
    expect(parseMajorUnits("1,00,000")).toBe(10_000_000);
  });

  test.each(["1,0", "12,34", ",100", "100,", "1,,000", "1.000,50", "1e3", "+1", "abc", "1 000"])(
    "%s is not a number", (value) => {
      expect(readMajorUnitsAt(value, 2)).toEqual({ ok: false, error: "not_a_number" });
    });

  test("each refusal has its own reason", () => {
    expect(readMajorUnitsAt("  ", 2)).toEqual({ ok: false, error: "empty" });
    expect(readMajorUnitsAt("-500", 2)).toEqual({ ok: false, error: "negative" });
    expect(readMajorUnitsAt("-500", 2, { allowNegative: true })).toEqual({ ok: true, minor: -50_000 });
    expect(readMajorUnitsAt("0", 2)).toEqual({ ok: false, error: "zero" });
    expect(readMajorUnitsAt("1.001", 2)).toEqual({ ok: false, error: "too_many_decimals" });
    expect(readMajorUnitsAt("35.5", 0)).toEqual({ ok: false, error: "too_many_decimals" });
    expect(readMajorUnitsAt("12.3456", 3)).toEqual({ ok: false, error: "too_many_decimals" });
    expect(readMajorUnitsAt("90071992547410", 2)).toEqual({ ok: false, error: "too_large" });
  });

  test("the scale comes from the server, never from Intl", () => {
    resetActiveCurrencyMetadata();
    expect(readMajorUnits("10")).toEqual({ ok: false, error: "unavailable" });
    setActiveCurrencyMetadata("INR", 2);
    setCurrencyRegistry([{ code: "KWD", minorDigits: 3 }]);
    expect(readMajorUnitsIn("1.234", "KWD")).toEqual({ ok: true, minor: 1_234 });
    expect(readMajorUnitsIn("1.234", "INR")).toEqual({ ok: false, error: "too_many_decimals" });
    expect(readMajorUnitsIn("1", "THB")).toEqual({ ok: false, error: "unavailable" });
  });

  test("the sentences name the scale and give an example at it", () => {
    expect(majorUnitErrorText("too_many_decimals", 2)).toBe("Use 2 decimal places or fewer.");
    expect(majorUnitErrorText("too_many_decimals", 0)).toBe("This currency has no decimals. Enter a whole number.");
    expect(majorUnitErrorText("not_a_number", 3)).toBe("Enter a number, such as 250 or 1,250.500.");
    expect(majorUnitErrorText("not_a_number", 0)).toBe("Enter a number, such as 250 or 1,250.");
    expect(majorUnitErrorText("too_large", 2)).toBe("This amount is too large.");
  });
});
