/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { authStatus, bootstrap, shellActions, deferred, mockServer, stubMatchMedia, renderPage } from "@/test/harness";
import { OverviewPage } from "./OverviewPage";
import { Standing } from "./overview/NeedsAction";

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
      recentActivity: [{ id: "nov", accountId: "a-hdfc", payeeName: "November cafe", date: "2026-11-10", amountCents: -550_00, cleared: true, categoryId: "c-food", tags: [] }],
    },
  });
  renderPage("/overview", <OverviewPage />, "/overview?asOf=2026-11-30");
  expect(await screen.findByRole("button", { name: "Transaction details for November cafe" })).toBeTruthy();
  expect(screen.getByText("Net refund")).toBeTruthy();
  expect(document.querySelector("[data-slot=overview-row-bar]")).toBeNull();
  const category = screen.getByRole("link", { name: /Dining out.*550/ });
  expect(category.getAttribute("href")).toContain("start=2026-11-01&end=2026-11-30&metric=spending&category=c-food");
  expect(screen.getByRole("link", { name: "View all activity" }).getAttribute("href")).toContain("start=2026-11-01&end=2026-11-30");
  expect(calls.filter((c) => c.path.includes("reports/breakdown") || c.path === "/api/v1/accounts")).toHaveLength(0);
});

test("a shortfall links straight to cover, with payday and cash flow still reachable", () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus });
  renderPage("/overview", <Standing data={bootstrap} />);
  const lead = screen.getByRole("link", { name: /Dining out overspent.*Cover overspending/ });
  expect(lead.getAttribute("href")).toBe("/budget?cover=c-food");
  expect(screen.getByRole("link", { name: /Plan payday/ }).getAttribute("href")).toBe("/budget?preview=payday");
  expect(screen.getByRole("link", { name: "Cash flow calendar" }).getAttribute("href")).toBe("/accounts?view=calendar");
});

test("daily balances show spending money, keep reserved rent out, then lead into next month", () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus });
  const funded = structuredClone(bootstrap);
  funded.budget.readyToAssign = 0;
  const dining = funded.budget.groups[0].categories[1];
  dining.status = "funded";
  dining.availableCents = 1200_00;
  renderPage("/overview", <Standing data={funded} />);
  expect(screen.getByRole("link", { name: /Dining out.*1,200/ }).getAttribute("href")).toBe("/budget?category=c-food");
  expect(screen.queryByText("Rent")).toBeNull();
  expect(screen.queryByText("Ready to Assign")).toBeNull();
  cleanup();
  funded.budget.period.elapsedDays = 30;
  renderPage("/overview", <Standing data={funded} />);
  expect(screen.getByRole("link", { name: /Plan next month/ }).getAttribute("href")).toBe("/budget?month=2027-01");
});

test("an overdue bill leads once, with its shortfall, and the next occurrence remains visible", () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus });
  const data = structuredClone(bootstrap);
  const due = {
    bill: { id: "b-1", name: "Laundry", payeeName: "Laundry", accountId: "a-hdfc", categoryId: "c-rent", amountCents: -500_00,
      cadence: "weekly", nextDueDate: "2026-12-05", anchorDay: null, autopay: false, remindDaysBefore: 1, active: true,
      notes: null, createdAt: 0, updatedAt: 0, accountName: "HDFC Savings", categoryName: "Rent" },
    dueDate: "2026-12-05", canMarkPaid: true, daysUntilDue: -1, status: "overdue", amountCents: 500_00,
    envelopeAvailableCents: 300_00, categoryName: "Rent", accountName: "HDFC Savings", covered: false, shortCents: 200_00,
  } as const;
  data.bills.dueSoon = [due, { ...due, dueDate: "2026-12-12", status: "due_soon", daysUntilDue: 6, canMarkPaid: false, shortCents: 500_00 }];
  renderPage("/overview", <Standing data={data} />);
  const lead = screen.getByRole("link", { name: /Laundry was due 1 day ago.*Short by ₹200/ });
  expect(lead.getAttribute("href")).toBe("/bills");
  expect(screen.getAllByRole("link", { name: /Laundry/ })).toHaveLength(2);
  expect(screen.getByRole("link", { name: /Laundry.*due in 6 days/ })).toBeTruthy();
});

test("the everyday estimate takes the lead without hiding payday or the account floors", async () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus, "GET /api/v1/reports/spending-room": {
    through: "2026-12-09", payday: "2026-12-10", days: 4, availableCents: 200000, everydayCents: 200000,
    dailyCents: 50099, shortfallCents: 0, accounts: [{ name: "Current", lowCents: 750000 }],
  } });
  const data = structuredClone(bootstrap);
  data.budget.groups[0].categories[1].status = "funded";
  renderPage("/overview", <Standing data={data} />);
  expect(await screen.findByText("₹500 a day · 4 days left")).toBeTruthy();
  expect(screen.getByRole("link", { name: /Plan payday/ })).toBeTruthy();
  expect(screen.getByText("₹7,500")).toBeTruthy();
});

test("the spending estimate starts before bootstrap finishes", async () => {
  stubMatchMedia();
  const boot = deferred<typeof bootstrap>();
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/bootstrap": () => boot.promise,
    "GET /api/v1/reports/spending-room": {
      through: "2026-12-09", payday: null, days: 4, availableCents: 200000, everydayCents: 200000,
      dailyCents: 50000, shortfallCents: 0, accounts: [],
    },
  });
  renderPage("/overview", <OverviewPage />);
  await waitFor(() => expect(calls.some(c => c.path.endsWith("/reports/spending-room"))).toBe(true));
  boot.resolve(bootstrap);
  await screen.findByText(/for everyday spending through/);
  expect(calls.filter(c => c.path.endsWith("/reports/spending-room"))).toHaveLength(1);
});

test.each(["owner", "member"])("first account options for a %s", async role => {
  stubMatchMedia();
  mockServer({
    "GET /api/v1/auth/status": { ...authStatus, user: { ...authStatus.owner, role } },
    "GET /api/v1/bootstrap": { ...bootstrap, accounts: [] },
    "GET /api/v1/overview": {},
  });
  renderPage("/overview", <OverviewPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
  expect(shellActions.openAddAccount).toHaveBeenCalled();
  expect(screen.queryByText("Net spending")).toBeNull();
  if (role === "owner") {
    expect(screen.getByRole("link", { name: "Settings → Agents" }).getAttribute("href")).toBe("/settings#agents");
    expect(screen.getByText(/bootstrap_household/).textContent).toContain(location.origin + "/api/v1/mcp");
  } else expect(screen.queryByText(/agent/i)).toBeNull();
});

test("an edit from recent activity shows the confirmed row before the figures refresh", async () => {
  stubMatchMedia();
  const range = { startDate: "2026-12-01", endDate: "2026-12-31" };
  const cafe = { id: "cafe", accountId: "a-hdfc", payeeName: "Cafe", date: "2026-12-05", amountCents: -550_00, notes: null, cleared: true, categoryId: "c-food", transferGroupId: null, tags: [] };
  const overview = {
    currencyCode: "INR",
    period: { ...range, month: "2026-12", cycleEnd: range.endDate, isCurrent: true, previousAsOf: "2026-11-30", nextAsOf: null,
      comparison: { days: 6, current: range, previous: range, shortened: false } },
    comparison: { available: false, reason: "No baseline" },
    flows: { spendingCents: 550_00, incomeCents: 0 }, categories: [], otherCategoryCents: 0, recentActivity: [cafe],
  };
  const refresh = deferred<unknown>();
  let saved = false;
  mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/payees": { payees: [] },
    "GET /api/v1/overview": () => (saved ? refresh.promise : overview),
    "PATCH /api/v1/transactions/cafe": () => { saved = true; return { transaction: { ...cafe, payeeName: "Bakery" } }; },
  });
  renderPage("/overview", <OverviewPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Transaction details for Cafe" }));
  fireEvent.change(await screen.findByRole("combobox", { name: "Payee" }), { target: { value: "Bakery" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("button", { name: "Transaction details for Bakery" })).toBeTruthy();
  refresh.resolve(overview);
});
