import { expect, test } from "vitest";

import { readState, resolveMonths, stepRange, writeState } from "./insightsFilters";

const CURRENT = "2026-10";

test("the URL round-trips every filter and leaves defaults and other keys alone", () => {
  const params = new URLSearchParams("report=income-expense&range=custom&from=2026-07&to=2026-10&categoryId=a&categoryId=b&accountId=x&by=groups&asOf=2026-09-01");
  const state = readState(params);
  expect(state).toEqual({
    report: "income-expense", range: "custom", from: "2026-07", to: "2026-10",
    categoryIds: ["a", "b"], accountIds: ["x"], grouping: "groups",
  });
  expect(readState(writeState(params, state))).toEqual(state);
  expect(writeState(params, state).get("asOf")).toBe("2026-09-01");
  expect(writeState(new URLSearchParams(), readState(new URLSearchParams())).toString()).toBe("");
});

test("an unknown report or a broken custom range falls back to the defaults", () => {
  expect(readState(new URLSearchParams("report=sankey&range=custom&from=2026-10&to=2026-07"))).toMatchObject({
    report: "breakdown", range: "last-6", from: null, to: null,
  });
});

test("presets resolve against the household's current month", () => {
  const months = (range: string) => resolveMonths(readState(new URLSearchParams({ range })), CURRENT);
  expect(months("this-month")).toEqual({ startMonth: "2026-10", endMonth: "2026-10" });
  expect(months("last-3")).toEqual({ startMonth: "2026-08", endMonth: "2026-10" });
  expect(months("last-12")).toEqual({ startMonth: "2025-11", endMonth: "2026-10" });
  expect(months("ytd")).toEqual({ startMonth: "2026-01", endMonth: "2026-10" });
  expect(months("last-year")).toEqual({ startMonth: "2025-01", endMonth: "2025-12" });
  expect(months("all")).toEqual({ endMonth: "2026-10" });
});

test("the arrows step a range by its own length and stop at the current month", () => {
  const lastThree = readState(new URLSearchParams("range=last-3"));
  const back = stepRange(lastThree, CURRENT, -1);
  expect(back).toMatchObject({ range: "custom", from: "2026-05", to: "2026-07" });
  expect(stepRange(lastThree, CURRENT, 1)).toBeNull();
  expect(back && stepRange(back, CURRENT, 1)).toMatchObject({ from: "2026-08", to: "2026-10" });
  expect(stepRange(readState(new URLSearchParams("range=all")), CURRENT, -1)).toBeNull();
  expect(stepRange(readState(new URLSearchParams("range=last-year")), CURRENT, -1)).toMatchObject({ from: "2024-01", to: "2024-12" });
});
