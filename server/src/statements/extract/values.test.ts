import { describe, expect, test } from "vitest";

import { parseCsv } from "./csv.ts";
import { datesInText, monthDaysInText, parseMoney, signMarkersOf } from "./values.ts";

describe("parseMoney", () => {
  test.each([
    ["1,23,456.78", 2, { minorUnits: 12_345_678, sign: null }],
    ["450.00 Dr", 2, { minorUnits: 45_000, sign: -1 }],
    ["12,000.00 Cr", 2, { minorUnits: 1_200_000, sign: 1 }],
    ["(99.50)", 2, { minorUnits: 9_950, sign: -1 }],
    ["-1,250", 2, { minorUnits: 125_000, sign: -1 }],
    ["₹ 99", 2, { minorUnits: 9_900, sign: null }],
    ["1,234", 0, { minorUnits: 1_234, sign: null }],
  ] as const)("reads %s at %i digits", (text, digits, expected) => {
    expect(parseMoney(text, digits)).toEqual(expected);
  });

  test("refuses a fraction the currency cannot hold instead of rounding it", () => {
    expect(parseMoney("10.005", 2)).toBeNull();
    expect(parseMoney("12.5", 0)).toBeNull();
    expect(parseMoney("12.50", 2)).toEqual({ minorUnits: 1_250, sign: null });
  });

  test("refuses text that is not a figure", () => {
    expect(parseMoney("UPI-1234", 2)).toBeNull();
    expect(parseMoney("1,2,3", 2)).toBeNull();
  });
});

test("signMarkersOf reads the Dr or Cr after each printing of one figure", () => {
  expect(signMarkersOf("July 31 SHOPKART 1,217.83 CR", 121_783, 2)).toEqual([1]);
  expect(signMarkersOf("05/09/26 ATM 500.00   500.00 Dr", 50_000, 2)).toEqual([null, -1]);
  expect(signMarkersOf("SHOPKART 2,499.00 CREDIT CARD 1,217.83cr.", 249_900, 2)).toEqual([null]);
  expect(signMarkersOf("SHOPKART 2,499.00", 121_783, 2)).toEqual([]);
});

test("monthDaysInText reads yearless month-first dates and skips dated or impossible ones", () => {
  expect(monthDaysInText("August 07 SWIGGY 1,217.83 and Sept 3 but not February 30 or August 25, 2026")).toEqual(["08-07", "09-03"]);
});

test("datesInText reads day-first, named and ISO dates and skips impossible ones", () => {
  expect(datesInText("05/09/26 Swiggy 14-Sep-2026 and 2026-09-20, not 31/02/26")).toEqual(["2026-09-05", "2026-09-14", "2026-09-20"]);
  expect(datesInText("18 Sep '26 Debit Interest and 05 Oct ’26")).toEqual(["2026-09-18", "2026-10-05"]);
});

test("parseCsv keeps quoted delimiters, doubled quotes and line breaks in one field", () => {
  expect(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\r\n')).toEqual([["a", "b"], ["x, y", 'say "hi"\nthere']]);
  expect(parseCsv("﻿Date;Amount\n01/09/26;-10,00\n")).toEqual([["Date", "Amount"], ["01/09/26", "-10,00"]]);
});
