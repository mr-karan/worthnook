/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import type { CardCyclesResponse } from "@/api/reports_card_cycles";
import { fmtCents } from "@/lib/money";
import { FrozenCardWarning } from "./FrozenCardWarning";

const http = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>() }));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return { ...original, api: { ...original.api, get: http.get } };
});

afterEach(() => {
  cleanup();
  http.get.mockReset();
});

const report = (frozen: CardCyclesResponse["frozen"]): CardCyclesResponse =>
  ({ asOf: "2026-10-25", costsSince: "2026-01-01", cards: [], unconfigured: [], frozen });

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter><FrozenCardWarning enabled /></MemoryRouter></QueryClientProvider>);
}

test("a frozen card with new charges warns and links to them", async () => {
  http.get.mockResolvedValue(report([
    { accountId: "plat", name: "Amex Platinum", since: "2026-10-20", newCharges: { count: 2, cents: 3_499_00, latestDate: "2026-10-22" } },
    { accountId: "res", name: "Amex Reserve", since: "2026-10-20", newCharges: { count: 0, cents: 0, latestDate: null } },
  ]));
  show();
  expect(await screen.findByText("A frozen card has new charges")).toBeTruthy();
  expect(http.get).toHaveBeenCalledWith("/api/v1/reports/card-cycles");
  expect(screen.getByText(fmtCents(3_499_00))).toBeTruthy();
  expect(screen.queryByText(/Amex Reserve/)).toBeNull();
  expect(screen.getByRole("link", { name: "Show charges" }).getAttribute("href"))
    .toBe("/transactions?range=custom&start=2026-10-20&end=2026-10-25&accounts=plat");
});

test("frozen cards with no new charges show nothing", async () => {
  http.get.mockResolvedValue(report([
    { accountId: "res", name: "Amex Reserve", since: "2026-10-20", newCharges: { count: 0, cents: 0, latestDate: null } },
  ]));
  const { container } = show();
  await vi.waitFor(() => expect(http.get).toHaveBeenCalled());
  expect(container.textContent).toBe("");
});
