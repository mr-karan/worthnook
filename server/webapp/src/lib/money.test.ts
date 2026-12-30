import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { amountPlaceholder,
  amountPreview,
  currencyMinorDigits,
  fmtCents,
  moneyColumn,
  formatMajorUnits,
  majorUnitErrorText,
  parseMajorUnits,
  readMajorUnits,
  readMajorUnitsAt,
  resetActiveCurrencyMetadata,
  setActiveCurrencyMetadata,
} from "./money";

beforeEach(() => setActiveCurrencyMetadata("INR", 2));
afterEach(resetActiveCurrencyMetadata);

describe("whole-unit money display", () => {
  test("keeps exact fractions by default", () => {
    expect(fmtCents(23_337_549)).toBe("₹2,33,375.49");
    expect(formatMajorUnits(23_337_550)).toBe("233375.50");
  });

  test("uses zero-decimal currency minor units without division", () => {
    setActiveCurrencyMetadata("JPY", 0);
    expect(fmtCents(-1_234)).toBe("-¥1,234");
    expect(fmtCents(1_234)).toBe("¥1,234");
  });

  test("uses the household scale rather than an assumed two digits", () => {
    setActiveCurrencyMetadata("USD", 3);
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

    expect(setActiveCurrencyMetadata("USD", 7)).toBe(false);
    expect(parseMajorUnits("1.00")).toBeNull();
  });
});

test("every amount reads back as itself at each scale, and 1.5 is 1.50", () => {
  for (const digits of [0, 2, 3]) {
    setActiveCurrencyMetadata("INR", digits);
    for (const minor of [0, 1, 5, 50, 100, 105, 1_050, 12_345_678]) for (const cents of [minor, -minor]) {
      expect(parseMajorUnits(formatMajorUnits(cents), { allowNegative: true, allowZero: true }), `${cents} at ${digits}`).toBe(cents || 0);
    }
  }
  expect(readMajorUnitsAt("1.5", 2)).toEqual({ ok: true, minor: 150 });
});

describe("a currency with another scale", () => {
  test("reads at the scale the server sent", () => {
    expect(readMajorUnitsAt("12.345", 3)).toEqual({ ok: true, minor: 12_345 });
    expect(setActiveCurrencyMetadata("JPY", 0)).toBe(true);
    expect(formatMajorUnits(3500)).toBe("3500");
    expect(currencyMinorDigits()).toBe(0);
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

  test.each([",100", "100,", "1,,000", "1.00,50", "0.123,45", "1,23,45", "1,234,56", "1e3", "+1", "abc", "1 000"])(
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
    expect(readMajorUnits("1.234")).toEqual({ ok: false, error: "too_many_decimals" });
  });

  test("the sentences name the scale and give an example at it", () => {
    expect(majorUnitErrorText("too_many_decimals", 2)).toBe("Use 2 decimal places or fewer.");
    expect(majorUnitErrorText("too_many_decimals", 0)).toBe("This currency has no decimals. Enter a whole number.");
    expect(majorUnitErrorText("not_a_number", 3)).toBe("Enter a number, such as 250 or 1,250.500.");
    expect(majorUnitErrorText("not_a_number", 0)).toBe("Enter a number, such as 250 or 1,250.");
    expect(majorUnitErrorText("too_large", 2)).toBe("This amount is too large.");
  });
});

test.each([
  ["INR", 2, 100, "₹1", "₹1.00", "₹1.01"],
  ["USD", 3, 1000, "$1", "$1.000", "$1.001"],
  ["JPY", 0, 1, "¥1", "¥1", "¥2"],
] as const)("aligned and standalone amounts in %s", (code, digits, unit, whole, padded, next) => {
  setActiveCurrencyMetadata(code, digits);
  expect(fmtCents(unit)).toBe(whole);
  expect(moneyColumn([0, unit, -unit])(unit)).toBe(whole);
  const mixed = moneyColumn([unit, unit + 1]);
  expect(mixed(unit)).toBe(padded);
  expect(mixed(unit + 1)).toBe(next);
});

test("an amount may carry the household currency's own marks, and no other", () => {
  setActiveCurrencyMetadata("INR", 2);
  for (const text of ["₹1,500", "Rs 1500", "Rs. 1,500", "1,500/-", "INR 1500", "₹ 1,500.00 "]) expect(parseMajorUnits(text)).toBe(1500_00);
  expect(parseMajorUnits("-₹20", { allowNegative: true })).toBe(-20_00);
  for (const text of ["$1500", "1500 Rs 20", "Rs", "1500/-/-"]) expect(parseMajorUnits(text)).toBeNull();
  setActiveCurrencyMetadata("GBP", 2);
  expect(parseMajorUnits("£1,850.40")).toBe(1850_40);
  expect(parseMajorUnits("1500/-")).toBeNull();
});

test("spaces may group thousands, and a currency's short symbol is its own", () => {
  setActiveCurrencyMetadata("CAD", 2);
  for (const text of ["12 500", "12\u00a0500.00", "$12,500", "CA$12,500"]) expect(parseMajorUnits(text), text).toBe(12_500_00);
  for (const text of ["12 50", "1 2", "0 50", "0 500", "1234 500", "1 234,567", "1,234 567"]) expect(parseMajorUnits(text), text).toBeNull();
});

test.each([["JPY", 0, "0"], ["USD", 2, "0.00"], ["KWD", 3, "0.000"]])("an empty %s amount shows its own decimals", (code, digits, text) => {
  setActiveCurrencyMetadata(code, digits);
  expect(amountPlaceholder()).toBe(text);
});

describe("every shape an amount can take, by number of decimals", () => {
  const read = (text: string, options = {}) => { const reading = readMajorUnits(text, options); return reading.ok ? reading.minor : reading.error; };
  const shapes: [string, jpy: number | string, pln: number | string, kwd: number | string][] = [
    ["1234", 1234, 123_400, 1_234_000],
    ["1,234", 1234, 123_400, "unclear_comma"],
    ["1 234", 1234, 123_400, 1_234_000],
    ["1,234,567", 1_234_567, 123_456_700, 1_234_567_000],
    ["1,00,000", 100_000, 10_000_000, 100_000_000],
    ["32.50", "too_many_decimals", 3250, 32_500],
    ["1.234", "too_many_decimals", "too_many_decimals", 1234],
    ["1,234.50", "too_many_decimals", 123_450, 1_234_500],
    ["32,50", "too_many_decimals", 3250, 32_500],
    ["5,5", "too_many_decimals", 550, 5_500],
    ["200,00", "too_many_decimals", 20_000, 200_000],
    ["1234,56", "too_many_decimals", 123_456, 1_234_560],
    ["1.234,56", "too_many_decimals", 123_456, 1_234_560],
    ["12 345,67", "too_many_decimals", 1_234_567, 12_345_670],
    ["12\u202f345,67", "too_many_decimals", 1_234_567, 12_345_670],
    ["1.234.567,8", "too_many_decimals", 123_456_780, 1_234_567_800],
    ["1.234,500", "too_many_decimals", "too_many_decimals", 1_234_500],
    ["0,500", "too_many_decimals", "too_many_decimals", 500],
    ["0,50", "too_many_decimals", 50, 500],
    ["1.234.567", "not_a_number", "not_a_number", "not_a_number"],
    ["200+50", 250, 25_000, 250_000],
    ["1200 - 150", 1050, 105_000, 1_050_000],
    ["1,234+1", 1235, 123_500, "unclear_comma"],
    ["32,50+1,25", "too_many_decimals", 3375, 33_750],
    ["50-80", "below_zero", "below_zero", "below_zero"],
    ["50-50", "zero", "zero", "zero"],
    ["-5", "negative", "negative", "negative"],
    ["-50+80", 30, 3000, 30_000],
    ...["5+", "+5", "5++5", "5+-5", "5--5", "5*2", "(5+5)", "5+abc", "100-"].map((text) => [text, "not_a_number", "not_a_number", "not_a_number"] as [string, string, string, string]),
  ];
  test.each(shapes)("%s", (text, ...expected) => {
    for (const [i, [code, digits]] of ([["JPY", 0], ["PLN", 2], ["KWD", 3]] as const).entries()) {
      setActiveCurrencyMetadata(code, digits);
      expect(read(text), code).toBe(expected[i]);
    }
  });

  test("fields that take less than zero keep doing so", () => {
    setActiveCurrencyMetadata("USD", 2);
    const signed = { allowNegative: true, allowZero: true };
    expect(["-5", "-1,234.50", "-32,50", "-$20", "$-5", "50-80", "-50-80", "50-50"].map((text) => read(text, signed)))
      .toEqual([-500, -123_450, -3250, -2000, -500, -3000, -13_000, 0]);
  });

  test("currency marks may stand on each part of a sum", () => {
    expect(["₹200+₹50", "1,500/-", "200+50/-", "Rs. 200 + 50"].map((text) => read(text))).toEqual([25_000, 150_000, 25_000, 25_000]);
  });

  test("the preview shows only what the text leaves in doubt", () => {
    setActiveCurrencyMetadata("USD", 2);
    expect(["200+50", "32,50", "1,234", "1,234.50", "$5", "abc", "50-80", ""].map((text) => amountPreview(text)))
      .toEqual(["= $250.00", "= $32.50", null, null, null, null, null, null]);
    expect(amountPreview("50-80", { allowNegative: true })).toBe("= -$30.00");
    setActiveCurrencyMetadata("KWD", 3);
    expect(amountPreview("1,500")).toBeNull();
    expect(amountPreview("0,500")).toMatch(/0\.500$/);
  });
});
