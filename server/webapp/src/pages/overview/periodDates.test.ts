import { expect, test } from "vitest";

import { formatPeriodDate, formatPeriodRange } from "./periodDates";

test("a range within one year names the year once", () => {
  const range = formatPeriodRange("2026-09-01", "2026-09-30");
  expect(range).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(range.match(/2026/g)).toHaveLength(1);
  expect(range.endsWith(formatPeriodDate("2026-09-30"))).toBe(true);
});
