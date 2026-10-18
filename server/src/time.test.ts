import { describe, expect, test } from "vitest";

import { addDays, addMonths, dayDiff, isValidYmd, lastDayOfMonth } from "./time.ts";

describe("UTC civil dates", () => {
  test("signed day differences and negative shifts cross months and leap days", () => {
    expect(dayDiff("2026-06-10", "2026-06-03")).toBe(7);
    expect(dayDiff("2026-06-03", "2026-06-10")).toBe(-7);
    expect(addDays("2026-06-30", 1)).toBe("2026-07-01");
    expect(addDays("2026-06-01", -1)).toBe("2026-05-31");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });

  test("small ISO years never become twentieth-century dates", () => {
    expect(isValidYmd("0099-02-28")).toBe(true);
    expect(isValidYmd("0099-02-29")).toBe(false);
    expect(addDays("0099-01-01", -1)).toBe("0098-12-31");
    expect(addMonths("0099-01", -1)).toBe("0098-12");
    expect(lastDayOfMonth("0099-02")).toBe("0099-02-28");
  });

  test("rejects impossible days and respects leap-year month ends", () => {
    expect(isValidYmd("2024-02-29")).toBe(true);
    expect(isValidYmd("2026-02-29")).toBe(false);
    expect(isValidYmd("2026-04-31")).toBe(false);
    expect(isValidYmd("2026-2-1")).toBe(false);
    expect(lastDayOfMonth("2024-02")).toBe("2024-02-29");
    expect(lastDayOfMonth("2026-02")).toBe("2026-02-28");
    expect(addMonths("2026-12", 2)).toBe("2027-02");
    expect(addMonths("2026-01", -2)).toBe("2025-11");
  });
});
