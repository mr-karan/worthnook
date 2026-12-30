import { afterEach, describe, expect, test } from "vitest";

import { fullDate, isIsoDate, isMonthKey, iso, parseIsoDate, readDate, shiftMonth, shortDate } from "./dates";
import { setActiveCurrencyMetadata } from "./money";

describe("ISO calendar dates", () => {
  test("formats readable dates", () => {
    expect(shortDate("2026-10-05", "2026-12-29")).toBe("5 Oct");
    expect(shortDate("2027-01-01", "2026-12-29")).toBe("1 Jan 2027");
  });

  test("formats local dates as YYYY-MM-DD", () => {
    expect(iso(new Date(2026, 6, 1))).toBe("2026-07-01");
  });

  test("accepts only exact valid YYYY-MM-DD values", () => {
    expect(isIsoDate("2026-07-01")).toBe(true);
    expect(isIsoDate("01 07 2026")).toBe(false);
    expect(isIsoDate("01-07-2026")).toBe(false);
    expect(isIsoDate("2026-7-1")).toBe(false);
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2024-02-29")).toBe(true);
  });

  test("parses without UTC conversion or overflow", () => {
    const parsed = parseIsoDate("2026-12-31");
    expect(parsed?.getFullYear()).toBe(2026);
    expect(parsed?.getMonth()).toBe(11);
    expect(parsed?.getDate()).toBe(31);
    expect(parseIsoDate("2026-13-01")).toBeNull();
    expect(parseIsoDate("2026-04-31")).toBeNull();
  });
});

describe("month keys", () => {
  test("steps across a year boundary and rejects a malformed month", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(isMonthKey("2026-13")).toBe(false);
    expect(isMonthKey("2026-1")).toBe(false);
    expect(isMonthKey(null)).toBe(false);
    expect(isMonthKey("2026-06")).toBe(true);
  });
});

describe("typed dates", () => {
  afterEach(() => setActiveCurrencyMetadata("INR", 2));
  const today = new Date(2026, 11, 29);
  const read = (text: string) => { const reading = readDate(text, today); return "date" in reading ? reading.date : reading.error; };

  test("a numeric date follows the household's order, and one that fits only the other order is still read", () => {
    setActiveCurrencyMetadata("INR", 2);
    for (const text of ["5/1/27", "5-1-2027", "05.01.2027", "5 1 27", "5 Jan 2027", "5th January 2027", "Jan 5, 2027", "2027-01-05", "2027/1/5"]) expect(read(text), text).toBe("2027-01-05");
    expect(read("12/29/2026")).toBe("2026-12-29");
    expect(fullDate("2027-01-05")).toBe("5 Jan 2027");
    setActiveCurrencyMetadata("USD", 2);
    expect(read("5/1/27")).toBe("2027-05-01");
    expect(read("29/12/2026")).toBe("2026-12-29");
    expect(read("5 Jan 2027")).toBe("2027-01-05");
    expect(fullDate("2027-01-05")).toBe("Jan 5, 2027");
  });

  test("words for near days, and a reason for what is not a date", () => {
    expect([read("Today"), read("yesterday"), read("tomorrow")]).toEqual(["2026-12-29", "2026-12-28", "2026-12-30"]);
    for (const text of ["5/1", "5 Jan", "soon", "5/1/7", "5 1 2027 9", "5 foo 2027"]) expect(read(text), text).toBe("Enter a date like 29 Dec 2026, or pick one from the calendar.");
    expect(read("30 Feb 2027")).toBe("This date does not exist.");
    expect(read("0001-01-01")).toBe("Choose a date from 1900 onward.");
  });
});
