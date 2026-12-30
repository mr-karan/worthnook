/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { App } from "@/App";
import type { OverviewResponse } from "@/api/overview";
import { authStatus, bootstrap, mockServer, plan, renderPage, stubMatchMedia } from "@/test/harness";
import { PAGES } from "./pages";

const month = (asOf: string, spendingCents: number): OverviewResponse => ({
  currencyCode: "INR", otherCategoryCents: 0, categories: [], recentActivity: [],
  comparison: { available: false, reason: "No baseline" },
  flows: { grossCents: spendingCents, refundsCents: 0, spendingCents, incomeCents: 0, investingCents: 0, unclassifiedInflowCents: 0, transfersCents: 0, repaymentsCents: 0 },
  period: {
    kind: "month", month: asOf.slice(0, 7), startDate: `${asOf.slice(0, 7)}-01`, endDate: asOf, cycleEnd: asOf, salaryDay: 1, today: "2026-12-06",
    isCurrent: asOf === "2026-12-06", nextAsOf: null,
    previousAsOf: { "2026-12-06": "2026-11-30", "2026-11-30": "2026-10-31" }[asOf] ?? "2026-09-30",
    comparison: { days: 1, shortened: false, current: { startDate: asOf, endDate: asOf }, previous: { startDate: asOf, endDate: asOf } },
  },
});

let offline = false;
const online = (answer: (path: string) => unknown) => (call: { path: string }) => offline ? new Promise(() => {}) : answer(call.path);
function serve(asked: Record<string, unknown> = {}) {
  return mockServer({
    "GET /api/v1/auth/status": { ...authStatus, aiEnabled: false },
    "GET /api/v1/bootstrap": online(() => bootstrap),
    "GET /api/v1/accounts": online(() => ({ accounts: bootstrap.accounts })),
    "GET /api/v1/payees": online(() => ({ payees: [] })),
    "GET /api/v1/overview": online((path) => month(new URLSearchParams(path.split("?")[1]).get("asOf") ?? "2026-12-06", path.includes("2026-11-30") ? 777_00 : 555_00)),
    "GET /api/v1/budget/plan": online((path) => ({ ...plan, month: path.slice(-7), readyToAssign: 4_321_00 })),
    "GET /api/v1/reports/goals": online(() => []),
    "GET /api/v1/transactions/search": online(() => ({ nextCursor: null, transactions: [
      { id: "t-1", accountId: "a-hdfc", categoryId: null, payeeName: "Swiggy", amountCents: -340_00, date: "2026-12-05", occurredAt: null, notes: null, cleared: true, origin: "manual",
        transferAccountId: null, transferGroupId: null, recurrenceId: null, tags: [], createdAt: 1, updatedAt: 1 },
    ] })),
    ...asked,
  });
}

// The server here answers at once, so the preload would finish before a slow page import and never look beside the month on screen.
beforeAll(async () => { await Promise.all(Object.values(PAGES).map((page) => page.load())); });
beforeEach(() => { offline = false; stubMatchMedia((query) => query.includes("1024px")); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The app with the network cut once every request has been answered. */
async function openAndCut(at: string, last: string) {
  const calls = serve();
  renderPage("*", <App />, at);
  await waitFor(() => expect(calls.map((call) => call.path)).toContain(last), { timeout: 5_000 });
  await act(() => new Promise((done) => setTimeout(done, 50)));
  offline = true;
}

test("after the first screen, a page and the month before open without the network", async () => {
  await openAndCut("/overview", "/api/v1/reports/review");
  fireEvent.click(screen.getByRole("link", { name: "Previous month" }));
  expect(await screen.findByText("₹777")).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Activity" }));
  expect(await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ })).toBeTruthy();
});

test("Plan opens the months on both sides without the network, and its arrows work while a month loads", async () => {
  await openAndCut("/budget", "/api/v1/reports/review");
  fireEvent.click(await screen.findByRole("button", { name: "Next month" }));
  expect(await screen.findByText("January 2027")).toBeTruthy();
  expect(document.querySelector("[data-slot=ready-to-assign]")?.textContent).toContain("₹4,321");
  fireEvent.click(screen.getByRole("button", { name: "Next month" }));
  fireEvent.click(await screen.findByRole("button", { name: "Next month" }));
  expect(await screen.findByText("March 2027")).toBeTruthy();
});

test("Overview goes back past a month that is still loading", async () => {
  await openAndCut("/overview", "/api/v1/reports/review");
  fireEvent.click(screen.getByRole("link", { name: "Previous month" }));
  fireEvent.click(await screen.findByRole("link", { name: "Previous month" }));
  expect(await screen.findByText(/Oct 1 – Oct 31|1 Oct – 31 Oct/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Previous month" }).getAttribute("href")).toContain("asOf=2026-09-30");
});

test("with data saving on, only the page whose link is pressed loads early", async () => {
  Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
  try {
    const calls = serve();
    renderPage("*", <App />, "/overview");
    const goals = await screen.findByRole("link", { name: "Goals" });
    await act(() => new Promise((done) => setTimeout(done, 300)));
    const asked = () => calls.map((call) => call.path).filter((path) => /goals|recurring|review|payees/.test(path));
    expect(asked()).toEqual([]);
    fireEvent.pointerDown(goals);
    await waitFor(() => expect(asked()).toEqual(["/api/v1/reports/goals"]));
  } finally {
    Reflect.deleteProperty(navigator, "connection");
  }
});
