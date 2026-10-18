/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import type { InsightsSectionProps } from "./types";

const boundary = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  compact: false,
}));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return { ...original, api: { ...original.api, get: boundary.get } };
});

import { MerchantConcentration } from "./MerchantConcentration";

afterEach(() => {
  cleanup();
  boundary.get.mockReset();
  boundary.compact = false;
  vi.unstubAllGlobals();
});

const period: InsightsSectionProps["period"] = {
  kind: "month", month: "2026-06",
  startDate: "2026-10-01",
  endDate: "2026-10-04",
  cycleEnd: "2026-10-31",
  salaryDay: 1,
  today: "2026-10-04",
  isCurrent: true,
  previousAsOf: "2026-09-30",
  nextAsOf: null,
  comparison: {
    days: 4,
    shortened: false,
    current: { startDate: "2026-10-01", endDate: "2026-10-04" },
    previous: { startDate: "2026-09-27", endDate: "2026-09-30" },
  },
};

const report = {
  startDate: period.startDate,
  endDate: period.endDate,
  spendingCents: 100_000,
  merchantSpendingCents: 100_000,
  merchants: [{ payeeName: "Croma", spendingCents: 60_000, count: 4, share: 0.6, isNew: false }],
  otherMerchants: { spendingCents: 40_000, count: 3, payeeCount: 30, newPayeeCount: 0, share: 0.4 },
  netCredits: [],
};

function Location() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/insights"]}>
        <Routes>
          <Route path="/insights" element={<><MerchantConcentration period={period} /><Location /></>} />
          <Route path="/transactions" element={<Location />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test("Other payees keeps its tooltip but does not navigate", async () => {
  boundary.get.mockResolvedValue(report);
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: boundary.compact && query === "(max-width: 639px)",
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  }));
  const view = mount();
  await screen.findByText("30 others");
  const otherBar = view.container.querySelector("[data-slot=merchant-other-bar]");
  if (!(otherBar instanceof SVGElement)) throw new Error("Other payees bar is missing");
  fireEvent.click(otherBar);
  expect(screen.getByTestId("location").textContent).toBe("/insights");
  const trigger = screen.getByRole("button", { name: "Payee evidence" });
  expect(trigger.querySelector("svg")).not.toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("link", { name: /Croma, ₹600\.00 spending/ }).getAttribute("href"))
    .toBe("/transactions?range=custom&start=2026-10-01&end=2026-10-04&metric=spending&payee=Croma");
});

test("phone payee evidence uses full names and amounts instead of chart ticks", async () => {
  boundary.get.mockResolvedValue(report);
  boundary.compact = true;
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: boundary.compact && query === "(max-width: 639px)",
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  }));
  const view = mount();
  expect(await screen.findByRole("link", { name: /Croma, ₹600\.00 spending/ })).toBeTruthy();
  expect(view.container.querySelector("[data-slot=chart]")).toBeNull();
  expect(screen.queryByText("30 others")).toBeNull();
});
