/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import type { OverviewResponse } from "@/api/overview";
import type { CardCyclesResponse } from "@/api/reports_card_cycles";
import { fmtCents } from "@/lib/money";
import { formatRegisterDate } from "@/pages/transactions/filters";
import { CardCycles } from "./CardCycles";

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
  today: "2026-09-30",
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

const report: CardCyclesResponse = {
  asOf: "2026-09-30",
  costsSince: "2026-01-01",
  cards: [{
    accountId: "card",
    name: "Everyday Card",
    statementDay: 15,
    paymentDueDay: 28,
    currentCycle: { startDate: "2026-09-16", endDate: "2026-10-15" },
    cycles: [
      { startDate: "2026-08-16", endDate: "2026-09-15", spendingCents: 50_000, current: false },
      { startDate: "2026-09-16", endDate: "2026-10-15", spendingCents: 30_000, current: true },
    ],
    lastStatement: { statementDate: "2026-09-15", dueDate: "2026-09-28", paymentCents: 50_000, status: { kind: "paid" } },
    costsYearToDateCents: 26_096_00,
  }],
  unconfigured: [],
  frozen: [],
};

test("card-cycle evidence links preserve the account, exact dates and amount", async () => {
  http.get.mockResolvedValue(report);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><CardCycles period={period} /></MemoryRouter></QueryClientProvider>);
  const trigger = await screen.findByRole("button", { name: "Cycle activity" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(trigger.querySelector("svg")).not.toBeNull();
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: "Cycle activity" })).toBe(trigger);
  const historical = report.cards[0]?.cycles[0];
  if (!historical) throw new Error("Historical cycle is missing");
  const label = `Everyday Card, ${formatRegisterDate(historical.startDate)} to ${formatRegisterDate(historical.endDate)}, ${fmtCents(historical.spendingCents)} spending. Open Activity.`;
  const cycle = await screen.findByRole("link", { name: label });
  expect(cycle.getAttribute("href")).toBe(
    "/transactions?range=custom&start=2026-08-16&end=2026-09-15&metric=spending&accounts=card",
  );
});

test("a card shows the interest and fees it charged this year", async () => {
  http.get.mockResolvedValue(report);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><CardCycles period={period} /></MemoryRouter></QueryClientProvider>);
  const since = formatRegisterDate("2026-01-01", { day: "numeric", month: "short", year: "numeric" });
  expect(await screen.findByText(`Interest and fees since ${since}:`, { exact: false })).toBeTruthy();
  expect(screen.getByText(fmtCents(26_096_00))).toBeTruthy();
});
