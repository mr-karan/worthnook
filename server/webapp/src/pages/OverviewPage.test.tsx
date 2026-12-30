/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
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
  expect(await screen.findByRole("button", { name: /^Transaction details for November cafe,/ })).toBeTruthy();
  expect(screen.queryByText("1 transaction")).toBeNull();
  expect(screen.getByText("Net refund")).toBeTruthy();
  expect(document.querySelector("[data-slot=overview-row-bar]")).toBeNull();
  const category = screen.getByRole("link", { name: /Dining out.*550/ });
  expect(category.getAttribute("href")).toContain("start=2026-11-01&end=2026-11-30&metric=spending&category=c-food");
  expect(screen.getByRole("link", { name: "View all activity" }).getAttribute("href")).toContain("start=2026-11-01&end=2026-11-30");
  expect(calls.filter((c) => c.path.includes("reports/breakdown") || c.path === "/api/v1/accounts")).toHaveLength(0);
});

test("spending that Ready to Assign can cover asks for money without an alarm, with payday and cash flow still reachable", () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus });
  renderPage("/overview", <Standing data={bootstrap} />);
  const lead = screen.getByRole("link", { name: /Dining out needs.*500.*Assign money/ });
  expect(lead.getAttribute("href")).toBe("/budget?cover=c-food");
  expect(lead.parentElement!.className).not.toContain("money-out");
  expect(screen.getByRole("link", { name: /Plan this money/ }).getAttribute("href")).toBe("/budget?preview=payday");
  expect(screen.getByRole("link", { name: "Cash flow calendar" }).getAttribute("href")).toBe("/accounts?view=calendar");
});

const room = { through: "2026-12-31", payday: null, days: 26, availableCents: 0, everydayCents: 200000, dailyCents: 0, shortfallCents: 0, heldBack: [], accounts: [], shortAccounts: [] };

test("overspending with nothing left to cover it is still urgent, and the rest are counted as more", () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus });
  const data = structuredClone(bootstrap);
  data.budget.readyToAssign = 100_00;
  const dining = data.budget.groups[0].categories[1];
  data.budget.groups[0].categories.push(...["a", "b"].map((id) => ({ ...dining, categoryId: id, categoryName: id, availableCents: -100_00 })));
  renderPage("/overview", <Standing data={data} />);
  expect(screen.getByRole("link", { name: /Dining out overspent.*Cover overspending/ }).parentElement!.className).toContain("money-out");
  expect(screen.getByRole("link", { name: /2 more categories are overspent\. Cover them in Plan/ })).toBeTruthy();
});

test("an account below zero leads over a small overspent category, and one going below soon is named", async () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus, "GET /api/v1/reports/spending-room": { ...room, shortfallCents: 725_00, availableCents: 1_225_00,
    heldBack: [{ reason: "account", name: "Wallet", belowCents: 725_00, cents: 725_00 }, { reason: "account", name: "HDFC Savings", belowCents: 50_00, cents: 50_00 }],
    accounts: [{ name: "Wallet", lowCents: -725_00 }, { name: "HDFC Savings", lowCents: 100 }],
    shortAccounts: [{ accountId: "a-hdfc", name: "HDFC Savings", date: "2026-12-09", shortCents: 50_00 }, { accountId: "a-w", name: "Wallet", date: null, shortCents: 725_00 }] } });
  renderPage("/overview", <Standing data={bootstrap} />);
  const lead = await screen.findByRole("link", { name: /Wallet is below zero.*725.*See cash flow/ });
  expect(lead.getAttribute("href")).toBe("/accounts?view=calendar&income=all&accountId=a-w");
  expect(lead.parentElement!.className).toContain("money-out");
  expect(screen.getByRole("link", { name: /HDFC Savings goes below zero on 9 Dec 2026 by ₹50/ })).toBeTruthy();
  expect(screen.getByRole("link", { name: /Dining out needs ₹500 from Ready to Assign/ })).toBeTruthy();
  const steps = within(screen.getByRole("list", { name: "How the amount is worked out", hidden: true })).getAllByRole("listitem", { hidden: true }).map(step => step.textContent);
  expect(steps).toEqual([
    "In everyday categories₹2,000", "Kept back because Wallet is or goes ₹725 below zero-₹725",
    "Kept back because HDFC Savings is or goes ₹50 below zero-₹50", "For everyday spending₹1,225",
  ]);
  expect(screen.queryByText(/^Check a|more than you have/)).toBeNull();
});

test("a card reminder opens its payment category, and the longer list opens and closes", async () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus });
  const data = structuredClone(bootstrap);
  const payment = { ...data.budget.groups[0].categories[0], categoryId: "pay-amex", categoryName: "Amex", isCreditCardPayment: true };
  data.budget.groups[0].categories.push(payment);
  const card = { id: "card:1", kind: "card" as const, sourceId: "a-card", title: "Amex payment", dueDate: "2026-12-20", remindDate: "2026-12-17", amountCents: 3_000_00, covered: false, shortCents: 1_000_00, categoryName: "Amex" };
  data.bills.reminders = [card, ...[2, 3, 4].map((n) => ({ ...card, id: "card:" + n, sourceId: "x" + n, title: "Card " + n }))];
  renderPage("/overview", <Standing data={data} />);
  const row = screen.getByRole("link", { name: /Amex payment.*₹1,000 to set aside/ });
  expect(row.getAttribute("href")).toBe("/budget?category=pay-amex");
  fireEvent.click(screen.getByText("Show 2 more"));
  fireEvent.click(await screen.findByText("Show fewer"));
  expect(await screen.findByText("Show 2 more")).toBeTruthy();
});

test("a week with nothing due says so", () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus });
  const data = structuredClone(bootstrap);
  data.budget.readyToAssign = 0;
  data.budget.groups[0].categories[1].status = "funded";
  renderPage("/overview", <Standing data={data} />);
  expect(screen.getByText("Nothing due this week.")).toBeTruthy();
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
      cadence: "weekly", nextDueDate: "2026-12-05", endDate: null, anchorDay: null, autopay: false, remindDaysBefore: 1, active: true,
      notes: null, createdAt: 0, updatedAt: 0, accountName: "HDFC Savings", categoryName: "Rent" },
    dueDate: "2026-12-05", canMarkPaid: true, daysUntilDue: -1, status: "overdue", amountCents: 500_00,
    envelopeAvailableCents: 300_00, categoryName: "Rent", accountName: "HDFC Savings", covered: false, shortCents: 200_00,
  } as const;
  data.bills.dueSoon = [due, { ...due, dueDate: "2026-12-12", status: "due_soon", daysUntilDue: 6, canMarkPaid: false, shortCents: 500_00 }];
  renderPage("/overview", <Standing data={data} />);
  const lead = screen.getByRole("link", { name: /Laundry was due 1 day ago.*₹200 to set aside/ });
  expect(lead.getAttribute("href")).toBe("/bills");
  expect(screen.getAllByRole("link", { name: /Laundry/ })).toHaveLength(2);
  expect(screen.getByRole("link", { name: /Laundry.*due in 6 days/ })).toBeTruthy();
});

test("the everyday estimate takes the lead without hiding payday or the account floors", async () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus, "GET /api/v1/reports/spending-room": {
    through: "2026-12-09", payday: "2026-12-10", days: 4, availableCents: 200000, everydayCents: 200000,
    dailyCents: 50099, shortfallCents: 0, heldBack: [], accounts: [{ name: "Current", lowCents: 750000 }],
  } });
  const data = structuredClone(bootstrap);
  data.budget.groups[0].categories[1].status = "funded";
  renderPage("/overview", <Standing data={data} />);
  expect(await screen.findByText("₹500 a day · 4 days left")).toBeTruthy();
  expect(screen.getByText("Set aside for everyday spending until the 10 Dec 2026 deposit")).toBeTruthy();
  expect(screen.getByRole("link", { name: /Plan this money/ })).toBeTruthy();
  expect(screen.getByText("Your plan counts ₹40,000 in bank and cash accounts, with ₹12,500 not assigned yet.")).toBeTruthy();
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
      dailyCents: 50000, shortfallCents: 0, heldBack: [], accounts: [],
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
  const add = await screen.findByRole("button", { name: "Add account" });
  expect(screen.getByText(/never connects to your bank/)).toBeTruthy();
  fireEvent.click(add);
  expect(shellActions.openAddAccount).toHaveBeenCalled();
  expect(screen.queryByText("Net spending")).toBeNull();
  if (role === "owner") {
    const agent = screen.getByText("Set up with an AI agent instead");
    expect(agent.closest("details")?.open).toBe(false);
    expect(add.compareDocumentPosition(agent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: "invite your household" }).getAttribute("href")).toBe("/settings#household");
    fireEvent.click(agent);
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
  fireEvent.click(await screen.findByRole("button", { name: /^Transaction details for Cafe,/ }));
  fireEvent.change(await screen.findByRole("combobox", { name: "Payee" }), { target: { value: "Bakery" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("button", { name: /^Transaction details for Bakery,/ })).toBeTruthy();
  refresh.resolve(overview);
});
