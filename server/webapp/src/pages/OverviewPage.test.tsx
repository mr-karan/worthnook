/** @vitest-environment jsdom */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { authStatus, bootstrap, mockServer, stubMatchMedia, renderPage } from "@/test/harness";
import { OverviewPage } from "./OverviewPage";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("a past period gets categories, remainder and activity from the same response and links to the same dates", async () => {
  stubMatchMedia();
  const range = { startDate: "2026-11-01", endDate: "2026-11-30" };
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/overview": {
      currencyCode: "INR",
      period: { ...range, month: "2026-11", cycleEnd: range.endDate, isCurrent: false, previousAsOf: "2026-10-31", nextAsOf: bootstrap.today,
        comparison: { days: 30, current: range, previous: { startDate: "2026-10-01", endDate: "2026-10-30" }, shortened: false } },
      comparison: { available: false, reason: "No baseline" },
      flows: { spendingCents: 500_00, incomeCents: 0 },
      categories: [{ categoryId: "c-food", name: "Dining out", cents: 550_00 }],
      otherCategoryCents: -50_00,
      recentActivity: [{ id: "nov", accountId: "a-hdfc", payeeName: "November cafe", date: "2026-11-10", amountCents: -550_00, cleared: true, categoryId: "c-food" }],
    },
  });
  renderPage("/overview", <OverviewPage />, "/overview?asOf=2026-11-30");
  expect(await screen.findByRole("button", { name: "Transaction details for November cafe" })).toBeTruthy();
  expect(screen.getByText("Net refund")).toBeTruthy();
  expect(document.querySelector("[data-slot=overview-row-bar]")).toBeNull();
  const category = screen.getByRole("link", { name: /Dining out.*550.00/ });
  expect(category.getAttribute("href")).toContain("start=2026-11-01&end=2026-11-30&metric=spending&category=c-food");
  expect(screen.getByRole("link", { name: "View all activity" }).getAttribute("href")).toContain("start=2026-11-01&end=2026-11-30");
  expect(calls.filter((c) => c.path.includes("reports/breakdown") || c.path === "/api/v1/accounts")).toHaveLength(0);
});
