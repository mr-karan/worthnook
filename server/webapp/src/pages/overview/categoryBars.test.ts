import { describe, expect, test } from "vitest";

import type { OverviewResponse } from "@/api/overview";
import { categoryBars } from "./categoryBars";

function overview(
  categories: OverviewResponse["categories"],
  otherCategoryCents: number,
  spendingCents: number,
): OverviewResponse {
  return {
    categories,
    otherCategoryCents,
    flows: { spendingCents } as OverviewResponse["flows"],
  } as OverviewResponse;
}

describe("Overview category bars", () => {
  test("draws shares of net spending when every row is net spending", () => {
    const bars = categoryBars(
      overview(
        [
          { categoryId: "food", name: "Food", cents: 6000 },
          { categoryId: null, name: "Uncategorised", cents: 2000 },
        ],
        2000,
        10_000,
      ),
    );
    expect(bars.basis).toBe("share");
    expect(bars.rows.map((row) => [row.name, row.fill, row.credit])).toEqual([
      ["Food", 0.6, false],
      ["Uncategorised", 0.2, false],
      ["Other categories", 0.2, false],
    ]);
    // A share basis means the bars re-add to the hero figure, never past it.
    expect(bars.rows.reduce((total, row) => total + (row.fill ?? 0), 0)).toBeCloseTo(1);
  });

  test("a tiny category keeps its exact share, never an inflated minimum", () => {
    const bars = categoryBars(
      overview(
        [
          { categoryId: "rent", name: "Rent", cents: 99_900 },
          { categoryId: "sweets", name: "Sweets", cents: 100 },
        ],
        0,
        100_000,
      ),
    );
    expect(bars.basis).toBe("share");
    expect(bars.rows.map((row) => row.fill)).toEqual([0.999, 0.001]);
  });

  test("a refunded category is stated as a credit and never drawn as spending", () => {
    // Food ₹80 of spending; Travel refunded ₹30 more than it spent.
    const bars = categoryBars(
      overview(
        [
          { categoryId: "food", name: "Food", cents: 8000 },
          { categoryId: "travel", name: "Travel", cents: -3000 },
        ],
        0,
        5000,
      ),
    );
    // Shares of ₹50 would have made Food 160% of the period.
    expect(bars.basis).toBe("relative");
    expect(bars.rows[0]).toMatchObject({ name: "Food", fill: 1, credit: false });
    expect(bars.rows[1]).toMatchObject({ name: "Travel", cents: -3000, fill: null, credit: true });
  });

  test("a net-refund remainder is a credit row too", () => {
    const bars = categoryBars(
      overview([{ categoryId: "food", name: "Food", cents: 8000 }], -1000, 7000),
    );
    expect(bars.basis).toBe("relative");
    expect(bars.rows[1]).toMatchObject({ name: "Other categories", cents: -1000, fill: null, credit: true });
  });

  test("a refund-only period draws no bars at all", () => {
    const bars = categoryBars(
      overview([{ categoryId: "travel", name: "Travel", cents: -2000 }], 0, -2000),
    );
    expect(bars.basis).toBe("none");
    expect(bars.rows.map((row) => row.fill)).toEqual([null]);
  });

  test("a zero remainder is not listed, and an empty period has no rows", () => {
    expect(categoryBars(overview([{ categoryId: "food", name: "Food", cents: 100 }], 0, 100)).rows)
      .toHaveLength(1);
    expect(categoryBars(overview([], 0, 0)).rows).toHaveLength(0);
  });

  test("a row wider than the total cannot overflow its track", () => {
    // The server caps the ranked list at five, so a refund outside the top five
    // can leave a listed category above the period's net spending.
    const bars = categoryBars(
      overview([{ categoryId: "food", name: "Food", cents: 9000 }], -4000, 5000),
    );
    expect(bars.basis).toBe("relative");
    expect(bars.rows[0]!.fill).toBe(1);
  });
});
