import { describe, expect, test } from "vitest";

import { timestampLabel, dayHeading, formatTimeOfDay, splitMinorDigits, uncategorizedNote } from "./registerFormat";

describe("splitMinorDigits cuts the formatted string and keeps every digit", () => {
  test("two minor digits", () => {
    expect(splitMinorDigits("₹1,23,456.05", 2)).toEqual({ whole: "₹1,23,456", fraction: ".05" });
  });

  test("three minor digits", () => {
    expect(splitMinorDigits("KWD 1,234.567", 3)).toEqual({ whole: "KWD 1,234", fraction: ".567" });
  });

  test("a currency without minor digits stays whole", () => {
    expect(splitMinorDigits("¥1,234", 0)).toEqual({ whole: "¥1,234", fraction: "" });
  });

  test("an unexpected shape is never cut", () => {
    expect(splitMinorDigits("1.234,50 €", 2)).toEqual({ whole: "1.234,50 €", fraction: "" });
  });
});

test("dayHeading names the weekday and keeps today and yesterday relative", () => {
  const now = "2026-09-28";
  const weekday = (date: Date) => new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(date);
  expect(dayHeading("2026-09-24", now)).toContain(weekday(new Date(2026, 8, 24)));
  expect(dayHeading("2026-09-28", now)).toMatch(/^Today · /);
  expect(dayHeading("2026-09-27", now)).toMatch(/^Yesterday · /);
  expect(dayHeading("2025-12-31", now)).toContain("2025");
});

test("formatTimeOfDay reads the instant on the household clock", () => {
  // 2026-09-24T05:12:00Z is 10:42 in Asia/Kolkata and 01:12 in New York.
  const instant = Date.UTC(2026, 8, 24, 5, 12);
  expect(formatTimeOfDay(instant, "Asia/Kolkata")).toMatch(/10:42/);
  expect(formatTimeOfDay(instant, "America/New_York")).toMatch(/1:12/);
});


test("household midnight controls relative dates and detail timestamps", () => {
  const instant = Date.UTC(2026, 9, 1, 20);
  expect(dayHeading("2026-10-02", "2026-10-02")).toMatch(/^Today/);
  expect(dayHeading("2026-10-01", "2026-10-02")).toMatch(/^Yesterday/);
  // ICU versions differ on the date/time separator, so only date and clock are pinned.
  const kolkata = timestampLabel(instant, "Asia/Kolkata");
  expect(kolkata).toContain("2 Oct 2026");
  expect(kolkata).toContain("01:30");
  const losAngeles = timestampLabel(instant, "America/Los_Angeles");
  expect(losAngeles).toContain("1 Oct 2026");
  expect(losAngeles).toContain("13:00");
  expect(timestampLabel(instant, null)).toBe("Loading household time…");
});

describe("uncategorizedNote", () => {
  test("agrees with the count", () => {
    expect(uncategorizedNote(1)).toBe("1 needs a category");
    expect(uncategorizedNote(3)).toBe("3 need a category");
  });
});
