/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { OverviewResponse } from "@/api/overview";
import type { RecurringReport } from "@/api/reports_recurring";
import { RecurringTimeline } from "./RecurringTimeline";

const http = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>() }));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return { ...original, api: { ...original.api, get: http.get } };
});

afterEach(() => {
  cleanup();
  http.get.mockReset();
});

const period: OverviewResponse["period"] = {
  kind: "month", month: "2026-06",
  startDate: "2026-09-01",
  endDate: "2026-09-30",
  cycleEnd: "2026-09-30",
  salaryDay: 1,
  today: "2026-09-10",
  isCurrent: true,
  previousAsOf: "2026-08-31",
  nextAsOf: null,
  comparison: {
    days: 30,
    shortened: false,
    current: { startDate: "2026-09-01", endDate: "2026-09-30" },
    previous: { startDate: "2026-08-01", endDate: "2026-08-31" },
  },
};

const report: RecurringReport = {
  asOf: "2026-09-10",
  upcoming: [
    {
      recurrenceId: "salary", date: "2026-09-15", payeeName: "Salary", amountCents: 200_000,
      accountId: "checking", accountName: "Checking", categoryId: null, notes: null, cadence: "monthly", interval: 1,
    },
    {
      recurrenceId: "rent", date: "2026-09-20", payeeName: "Rent", amountCents: -80_000,
      accountId: "checking", accountName: "Checking", categoryId: null, notes: null, cadence: "monthly", interval: 1,
    },
  ],
  monthly: [{ month: "2026-08", actualCents: 80_000, committedCents: 80_000 }],
  flags: [],
};

test("scheduled income and payments share distinct colours and non-colour marks", async () => {
  http.get.mockResolvedValue(report);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RecurringTimeline period={period} /></QueryClientProvider>);

  const chart = await screen.findByRole("group", { name: "Scheduled dates, next 30 days" });
  const style = chart.querySelector("style");
  if (!style) throw new Error("Schedule series styles are missing");
  expect(style.textContent).toContain("--color-out: var(--muted-foreground)");
  expect(style.textContent).toContain("--color-in: var(--money-in)");
  const payment = screen.getByText("Scheduled payment").parentElement?.querySelector('[data-slot="scheduled-payment-swatch"]');
  const income = screen.getByText("Scheduled income").parentElement?.querySelector('[data-slot="scheduled-income-swatch"]');
  if (!payment || !income) throw new Error("Schedule legend marks are missing");
  expect(payment.getAttribute("data-encoding")).toBe("outlined-square");
  expect(income.getAttribute("data-encoding")).toBe("solid-circle");
  expect(income.getAttribute("style")).toContain("background-color: var(--money-in)");
  const chartText = chart.textContent ?? "";
  expect(chartText.indexOf("Scheduled payment")).toBeLessThan(chartText.indexOf("Scheduled income"));
});
