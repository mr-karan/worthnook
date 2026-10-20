/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { MonthAhead as MonthAheadData } from "@/api/monthAhead";
import { setActiveCurrencyMetadata } from "@/lib/money";

const state = vi.hoisted(() => ({ data: undefined as MonthAheadData | undefined }));
vi.mock("@/api/monthAhead", () => ({
  useMonthAhead: () => ({ data: state.data, isLoading: false, isError: false, error: null }),
}));

import { MonthAhead } from "./MonthAhead";
import { formatPeriodDate } from "./periodDates";

const next = { month: "2026-11", startDate: "2026-11-01", endDate: "2026-11-30",
  targetsCostCents: 50_000_00, neededCents: 50_000_00, assignedCents: 0, toGoCents: 50_000_00, assignableCents: 50_000_00 };
const base: MonthAheadData = { today: "2026-10-27", month: "2026-10", state: "current", fundedThrough: "2026-10-31", daysAhead: 4,
  next, expectedIncome: { cents: 80_000_00, basisMonths: 2 } };

beforeEach(() => setActiveCurrencyMetadata("INR", 2));
afterEach(cleanup);

function link() {
  render(<MemoryRouter><MonthAhead enabled /></MemoryRouter>);
  return screen.getByRole("link");
}

test("a funded next month reads as days ahead", () => {
  state.data = { ...base, state: "ahead", fundedThrough: "2026-11-30", daysAhead: 34, next: { ...next, toGoCents: 0 } };
  const row = link();
  expect(row.textContent).toBe(`Month ahead34 daysNovember is funded before it starts. Money has a job through ${formatPeriodDate("2026-11-30")}.Open Plan `);
  expect(row.getAttribute("data-state")).toBe("ahead");
});

test("only this month funded names what next month needs and links to Plan", () => {
  state.data = base;
  const row = link();
  expect(row.textContent).toContain("4 daysOctober is funded. November needs ₹50,000.00 more.Fund November");
  expect(row.getAttribute("href")).toBe("/budget");
});

test("an unfunded month sends the person to Plan", () => {
  state.data = { ...base, state: "behind", fundedThrough: null, daysAhead: 0 };
  const row = link();
  expect(row.textContent).toContain("0 daysOctober is not funded. Fund this month first.");
  expect(row.getAttribute("href")).toBe("/budget");
});

test("without targets there is no figure, only the way to set them", () => {
  state.data = { ...base, state: "no_targets", fundedThrough: null, daysAhead: 0 };
  expect(link().textContent).toBe("Month aheadSet targets in Plan to see how far ahead you are.Open Plan ");
});
