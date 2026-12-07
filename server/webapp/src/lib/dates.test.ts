import { describe, expect, test } from "vitest";

import { formatShortDate, isIsoDate, isMonthKey, iso, parseIsoDate, shiftMonth } from "./dates";

describe("ISO calendar dates", () => {
  test("formats readable dates from local calendar parts", () => {
    expect(formatShortDate(new Date(2026, 9, 5))).toBe("5 Oct");
    expect(formatShortDate(new Date(2026, 0, 1))).toBe("1 Jan");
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
