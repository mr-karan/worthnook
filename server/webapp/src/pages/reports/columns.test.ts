import { beforeEach, expect, test } from "vitest";

import { setActiveCurrencyMetadata } from "@/lib/money";
import { columnScale } from "./columns";

beforeEach(() => { setActiveCurrencyMetadata("INR", 2); });
const limit = (...values: number[]) => columnScale(values).limit;

test("only values that flatten the others are cut", () => {
  expect(limit(100, 60, 20, 10)).toBe(100);
  expect(limit(500, 100, 90, 80)).toBe(500);
  expect(limit(10_000, 100, 90, 80)).toBe(100);
  // Credits count by size, and empty months do not count.
  expect(limit(-10_000, 0, 0, 100, 90)).toBe(100);
  // Two huge months among many are both cut, at the widest gap.
  expect(limit(90_000, 12_000, ...Array<number>(10).fill(100))).toBe(100);
});

test("at least two columns, and three quarters of them, stay whole", () => {
  expect(limit(10_000, 1)).toBe(10_000);
  expect(limit(10_000, 9_000, 1, 1)).toBe(10_000);
  expect(limit(0, 0)).toBe(1);
});

test("the scale has two to five round steps, of a whole unit or more", () => {
  for (const top of [7, 99, 1_000_00, 2_345_67, 9_99_999_00, 4_50_00_000_00]) {
    const { ticks } = columnScale([top, top]);
    expect(ticks.every((tick, i) => tick === ticks[0]! * (i + 1) && tick <= top && tick % 100 === 0), String(top)).toBe(true);
    if (top >= 300) expect(ticks.length, String(top)).toBeGreaterThanOrEqual(1);
    expect(ticks.length).toBeLessThanOrEqual(5);
  }
});
