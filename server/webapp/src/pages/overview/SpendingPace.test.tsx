/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import type { PaceResponse } from "@/api/reports_pace";
import { resetActiveCurrencyMetadata, setActiveCurrencyMetadata } from "@/lib/money";
import { SpendingPace } from "./SpendingPace";

const report: PaceResponse = {
  period: {
    kind: "month", month: "2026-10", startDate: "2026-10-01", endDate: "2026-10-05", cycleEnd: "2026-10-31",
    salaryDay: 1, today: "2026-10-05", isCurrent: true, previousAsOf: "2026-09-30", nextAsOf: null,
    comparison: { days: 5, shortened: false, current: { startDate: "2026-10-01", endDate: "2026-10-05" }, previous: { startDate: "2026-09-01", endDate: "2026-09-05" } },
  },
  days: [{ day: 5, date: "2026-10-05", currentCents: 23_337_500, previousCents: 6_800_700, medianCents: 6_800_700 }],
  previous: { startDate: "2026-09-01", endDate: "2026-09-30" }, medianPeriodCount: 6,
  latest: { day: 5, spentCents: 23_337_500, usualCents: 6_800_700, deltaCents: 16_536_800 },
};

beforeEach(() => setActiveCurrencyMetadata("INR", 2));
afterEach(() => {
  cleanup();
  resetActiveCurrencyMetadata();
});
function view(data: PaceResponse) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["summary", "reports", "pace", "2026-10-05"], data);
  return render(<QueryClientProvider client={client}><SpendingPace asOf="2026-10-05" /></QueryClientProvider>);
}

test("zero-data periods omit the plot and legend, and retain the history note", () => {
  const rendered = view({ ...report, days: report.days.map((day) => ({ ...day, currentCents: 0, previousCents: null, medianCents: null })),
    medianPeriodCount: 0, latest: { day: 5, spentCents: 0, usualCents: null, deltaCents: null } });
  expect(screen.getByText("No spending in this period")).toBeTruthy();
  expect(screen.getByText("Not enough history for a usual pace.")).toBeTruthy();
  expect(rendered.container.querySelector("[data-slot=empty]")).not.toBeNull();
  expect(rendered.container.querySelector("[data-slot=chart]")).toBeNull();
  expect(screen.queryByRole("list", { name: "Spending pace series" })).toBeNull();
});

test("an empty period with history does not claim insufficient history", () => {
  view({ ...report, days: report.days.map((day) => ({ ...day, currentCents: 0, previousCents: 0, medianCents: 0 })),
    latest: { day: 5, spentCents: 0, usualCents: 0, deltaCents: 0 } });
  expect(screen.getByText("No spending in this period")).toBeTruthy();
  expect(screen.queryByText("Not enough history for a usual pace.")).toBeNull();
});

test("headline rounds display only and keeps the server's above/below verdict", () => {
  view({ ...report, latest: { ...report.latest, spentCents: 149, deltaCents: -50 } });
  expect(screen.getByText("Day 5: ₹1 spent, ₹1 below usual.")).toBeTruthy();
});

test("the headline uses the zero-decimal household currency", () => {
  setActiveCurrencyMetadata("JPY", 0);
  view({ ...report, latest: { ...report.latest, spentCents: 1_234, deltaCents: 50 } });
  expect(screen.getByText("Day 5: ¥1,234 spent, ¥50 above usual.")).toBeTruthy();
});

test("populated periods keep the server headline and put the legend in the header", () => {
  const rendered = view(report);
  expect(screen.getByText("Day 5: ₹2,33,375 spent, ₹1,65,368 above usual.")).toBeTruthy();
  const legend = screen.getByRole("list", { name: "Spending pace series" });
  expect(legend.closest("[data-slot=card-header]")).not.toBeNull();
  expect(rendered.container.querySelector("[data-slot=chart]")).not.toBeNull();
  expect(screen.getByText("Usual (median of last 6 periods)")).toBeTruthy();
});
