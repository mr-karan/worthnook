import { describe, expect, it } from "vitest";

import { ensureMonth, ensureRange, ensureYmd, todayYmd } from "../src/date.ts";

describe("todayYmd", () => {
  // 02:00 UTC is 1 October in Los Angeles and 2 October in Kolkata.
  const instant = new Date("2026-10-02T02:00:00Z");

  it("uses the household timezone, not the machine's", () => {
    expect(todayYmd("Asia/Kolkata", instant)).toBe("2026-10-02");
    expect(todayYmd("America/Los_Angeles", instant)).toBe("2026-10-01");
  });
});


describe("ensureYmd", () => {
  it("passes a real date through, including a leap day", () => {
    expect(ensureYmd("2026-03-15", "date")).toBe("2026-03-15");
    expect(ensureYmd("2024-02-29", "date")).toBe("2024-02-29");
  });

  it("rejects a malformed date and names the flag", () => {
    expect(() => ensureYmd("2026-3-1", "from")).toThrow(/--from/);
  });

  it("rejects a date that does not exist in the calendar", () => {
    expect(() => ensureYmd("2026-02-30", "from")).toThrow(/not a real calendar date/);
    expect(() => ensureYmd("2026-02-29", "to")).toThrow(/not a real calendar date/);
    expect(() => ensureYmd("2026-13-01", "to")).toThrow(/not a real calendar date/);
  });
});

describe("ensureRange", () => {
  it("rejects a reversed range and accepts an open or ordered one", () => {
    expect(() => ensureRange("2026-02-02", "2026-02-01")).toThrow(/after/);
    expect(() => ensureRange("2026-02-01", "2026-02-01")).not.toThrow();
    expect(() => ensureRange(undefined, "2026-02-01")).not.toThrow();
  });
});


describe("month flags", () => {
  it("validates a start-month key before reading server bounds", () => {
    expect(ensureMonth("2026-01", "month")).toBe("2026-01");
    for (const value of ["2026-1", "2026-00", "2026-99"]) expect(() => ensureMonth(value, "month")).toThrow(/real YYYY-MM/);
  });
});
