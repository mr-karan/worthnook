import { afterEach, expect, test } from "vitest";

import type { PaceDay } from "@/api/reports_pace";
import { resetActiveCurrencyMetadata, setActiveCurrencyMetadata } from "@/lib/money";
import { hasPaceData, paceAxis, paceDate, paceDayTicks } from "./paceChart";

const day = (currentCents: number | null, previousCents: number | null = null, medianCents: number | null = null): PaceDay => ({
  day: 1, date: "2026-10-01", currentCents, previousCents, medianCents,
});
afterEach(resetActiveCurrencyMetadata);

test("a large axis uses whole units with nice steps and at least 8% headroom", () => {
  const axis = paceAxis([day(23_337_500, 8_119_600, 8_189_050)]);
  expect(axis.ticks).toEqual([0, 10_000_000, 20_000_000, 30_000_000]);
  expect(axis.ticks.map(axis.format)).toEqual(["₹0", "₹1,00,000", "₹2,00,000", "₹3,00,000"]);
  expect(axis.domain[1]).toBeGreaterThanOrEqual(23_337_500 * 1.08);
  expect(axis.format(6_000_000)).toBe("₹60,000");
});

test("a thousands axis uses the same whole-unit formatter", () => {
  const axis = paceAxis([day(4_001_200)]);
  expect(axis.ticks.map(axis.format)).toEqual(["₹0", "₹20,000", "₹40,000", "₹60,000"]);
});

test("small amounts have distinct whole-unit ticks", () => {
  const axis = paceAxis([day(100)]);
  expect(axis.ticks.map(axis.format)).toEqual(["₹0", "₹1", "₹2"]);
  expect(axis.format(149)).toBe("₹1");
  expect(axis.format(150)).toBe("₹2");
  expect(axis.format(-150)).toBe("-₹2");
});

test("the geometry includes later comparisons and net refunds", () => {
  const axis = paceAxis([day(-1_000_000, 30_000_000)]);
  expect(axis.domain[0]).toBeLessThanOrEqual(-1_000_000);
  expect(axis.domain[1]).toBeGreaterThanOrEqual(30_000_000 * 1.08);
  expect(axis.format(-1_000_000)).toBe("-₹10,000");
});

test("axis units respect the server currency scale", () => {
  setActiveCurrencyMetadata("KWD", 3);
  const axis = paceAxis([day(25_000_000)]);
  expect(axis.ticks).toEqual([0, 10_000_000, 20_000_000, 30_000_000]);
  expect(axis.format(10_000_000)).toContain("10,000");
  setActiveCurrencyMetadata("JPY", 0);
  expect(paceAxis([day(25_000)]).format(10_000)).toBe("¥10,000");
});

test("zero and absent series are empty, but history and refunds remain data", () => {
  expect(hasPaceData([])).toBe(false);
  expect(hasPaceData([day(0, null, 0)])).toBe(false);
  expect(hasPaceData([day(null, 1)])).toBe(true);
  expect(hasPaceData([day(-1)])).toBe(true);
});

test("day labels are sparse and include the last day once", () => {
  expect(paceDayTicks(31)).toEqual([1, 5, 10, 15, 20, 25, 31]);
  expect(paceDayTicks(28)).toEqual([1, 5, 10, 15, 20, 25, 28]);
  expect(paceDayTicks(25)).toEqual([1, 5, 10, 15, 20, 25]);
  expect(paceDayTicks(3)).toEqual([1, 3]);
});

test("tooltip dates read as a weekday and date, without timezone drift", () => {
  expect(paceDate("2026-10-15")).toBe("Thu 15 Oct");
});
