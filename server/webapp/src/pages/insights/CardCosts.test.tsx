/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import type { OverviewResponse } from "@/api/overview";
import type { CardCostsResponse } from "@/api/reports_card_costs";
import { fmtCents } from "@/lib/money";
import { CardCosts } from "./CardCosts";

const http = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>() }));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return { ...original, api: { ...original.api, get: http.get } };
});

afterEach(() => {
  cleanup();
  http.get.mockReset();
});

const period = {
  kind: "month", month: "2026-10", startDate: "2026-10-01", endDate: "2026-10-31", cycleEnd: "2026-10-31",
  salaryDay: 1, today: "2026-10-18", isCurrent: true, previousAsOf: "2026-09-30", nextAsOf: null,
  comparison: {
    days: 18, shortened: true,
    current: { startDate: "2026-10-01", endDate: "2026-10-18" },
    previous: { startDate: "2026-09-01", endDate: "2026-09-18" },
  },
} satisfies OverviewResponse["period"];

const none = { interest: 0, late_fee: 0, forex: 0, annual_fee: 0, processing_fee: 0, gst: 0 };
const report: CardCostsResponse = {
  startDate: "2026-05-01", endDate: "2026-10-18",
  byKind: { ...none, interest: 26_096_00, gst: 4_697_28 }, totalCents: 30_793_28,
  months: [{ month: "2026-10", byKind: { ...none, interest: 26_096_00, gst: 4_697_28 }, totalCents: 30_793_28 }],
  cards: [{ accountId: "hdfc", name: "HDFC Card", byKind: { ...none, interest: 26_096_00, gst: 4_697_28 }, totalCents: 30_793_28 }],
};

test("the panel asks for six months to today and shows the server's figures", async () => {
  http.get.mockResolvedValue(report);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><CardCosts period={period} /></QueryClientProvider>);

  const kinds = await screen.findByRole("list", { name: "Charges by kind" });
  expect(http.get).toHaveBeenCalledWith("/api/v1/reports/card-costs?startDate=2026-05-01&endDate=2026-10-18");
  expect(within(kinds).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    `Interest and finance charges${fmtCents(26_096_00)}`,
    `GST on charges${fmtCents(4_697_28)}`,
  ]);
  const cards = screen.getByRole("list", { name: "Charges by card" });
  expect(cards.textContent).toBe(`HDFC Card${fmtCents(30_793_28)}`);
});
