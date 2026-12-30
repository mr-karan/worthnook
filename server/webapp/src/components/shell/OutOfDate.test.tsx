/** @vitest-environment jsdom */
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bootstrapQuery } from "@/api/ledger";
import { App } from "@/App";
import { SessionSync } from "@/hooks/useSession";
import { setReachable } from "@/lib/reach";
import { authStatus, bootstrap, mockServer, plan, renderPage, stubMatchMedia } from "@/test/harness";

vi.setConfig({ testTimeout: 15_000 });
beforeEach(() => stubMatchMedia((query) => query.includes("1024px")));
afterEach(() => { cleanup(); setReachable(true); vi.unstubAllGlobals(); });

const today = bootstrap.today;
const range = { startDate: "2026-12-01", endDate: today };
const flows = { grossCents: 555_00, refundsCents: 0, spendingCents: 555_00, incomeCents: 0, investingCents: 0, unclassifiedInflowCents: 0, transfersCents: 0, repaymentsCents: 0 };
const answers: Record<string, unknown> = {
  "GET /api/v1/auth/status": { ...authStatus, aiEnabled: false },
  "GET /api/v1/bootstrap": bootstrap,
  "GET /api/v1/accounts": { accounts: bootstrap.accounts },
  "GET /api/v1/payees": { payees: [] },
  "GET /api/v1/budget/plan": plan,
  "GET /api/v1/overview": {
    currencyCode: "INR", otherCategoryCents: 0, categories: [], recentActivity: [], comparison: { available: false, reason: "No baseline" }, flows,
    period: { kind: "month", month: "2026-12", ...range, cycleEnd: today, salaryDay: 1, today, isCurrent: true, nextAsOf: null, previousAsOf: "2026-11-30",
      comparison: { days: 1, shortened: false, current: range, previous: range } },
  },
  "GET /api/v1/reports/spending-room": { through: "2026-12-09", payday: null, days: 4, availableCents: 200000, everydayCents: 200000, dailyCents: 50000, shortfallCents: 0, heldBack: [], accounts: [] },
  "GET /api/v1/reports/goals": [],
  "GET /api/v1/reports/recurring": { asOf: today, flags: [], monthly: [],
    suggestions: [{ accountId: "a-hdfc", categoryId: "c-food", payeeName: "Lunchbox", amountCents: -10000, nextDueDate: "2026-12-20", firstDate: "2026-09-20" }] },
  "GET /api/v1/reports/review": { month: "2026-12", ...range, netCents: -4000, spendingCents: 4000, incomeCents: 0, refundsCents: 0, history: [], goalAssignments: [], previous: range,
    categories: [{ name: "Lunch", categoryId: "food", spendingCents: 4000, deltaCents: -500 }], payees: [{ payeeName: "Tea & Co", spendingCents: 4000 }] },
  "GET /api/v1/reports/forecast": { today, openingCents: 50000, hasIncome: true,
    paths: [{ kind: "current", lowCents: 50000, lowDate: today, differenceCents: 0, points: [{ date: "2027-01-05", balanceCents: 55000 }] }] },
  "GET /api/v1/reports/saved": { reports: [{ id: "r-1", name: "House", filters: { filterPayee: ["Painter"] }, period: { range: "all" }, gone: [], spendingCents: 845_000_00, count: 57 }] },
  "GET /api/v1/cash-flow": { today, through: "2027-01-05", accounts: bootstrap.accounts.map((account) => ({ ...account, openingCents: account.balanceCents })), events: [], incomes: [] },
  "GET /api/v1/transactions/search": ({ path }: { path: string }) => path.includes("totals=accounts")
    ? { totals: [{ accountId: "a-hdfc", spendingCents: 1_234_00, count: 1 }] }
    : { nextCursor: null, transactions: [{ id: "t-1", accountId: "a-hdfc", categoryId: null, payeeName: "Swiggy", amountCents: -340_00, date: "2026-12-05", occurredAt: null, notes: null,
      cleared: true, origin: "manual", transferAccountId: null, transferGroupId: null, recurrenceId: null, tags: [], createdAt: 1, updatedAt: 1 }] },
};

let client: QueryClient;
function Client() {
  client = useQueryClient();
  return null;
}
const refresh = () => act(() => client.refetchQueries({ type: "active" }));
const page = () => screen.getByRole("main").textContent!;
const balances = () => screen.getByRole("region", { name: "Account balances" }).textContent!;

async function open(at: string, shows: string, routes = answers) {
  mockServer(routes);
  renderPage("*", <><Client /><SessionSync /><App /></>, at);
  // A page loads its code the first time it opens, which can take seconds on a busy machine.
  await waitFor(() => expect(page()).toContain(shows), { timeout: 10_000 });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  return { page: page(), balances: balances() };
}

const PAGES: [string, string][] = [
  ["/overview", "₹555"], ["/budget", "Dining out"], ["/transactions", "Swiggy"], ["/bills", "1 to review"], ["/accounts", "HDFC Savings"],
  ["/accounts?view=calendar", "HDFC Savings"], ["/goals", "What are you saving for?"], ["/reports", "Tea & Co"], ["/reports?view=forecast", "Cash less card debt"],
  ["/reports?view=saved", "House"], ["/settings", "Month starts on"],
];

test.each(PAGES)("%s keeps its figures when the server can't be reached, under the bar only", async (at, shows) => {
  const before = await open(at, shows);
  vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
  await refresh();
  await screen.findByText("Can’t reach the server.");
  expect({ page: page(), balances: balances() }).toEqual(before);
});

const warning = "These figures may be out of date.";

test("a server error on refresh shows one warning and retries the failed reads", async () => {
  const before = await open("/overview", "₹555");
  const message = "Internal server error";
  const fail = () => Response.json({ error: message }, { status: 500 });
  mockServer({
    ...answers,
    "GET /api/v1/overview": fail,
    "GET /api/v1/reports/spending-room": fail,
  });
  await refresh();

  const alert = screen.getByRole("alert");
  expect(within(alert).getByText(warning)).toBeTruthy();
  expect(within(alert).getByText(message)).toBeTruthy();
  expect(page()).toBe(alert.textContent + before.page);
  expect(balances()).toBe(before.balances);
  expect(screen.queryByText("Can’t reach the server.")).toBeNull();

  const calls = mockServer(answers);
  fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
  expect(calls.map(({ path }) => path)).toEqual(["/api/v1/overview", "/api/v1/reports/spending-room"]);
  await waitFor(() => expect(page()).toBe(before.page));
});

const membersPath = "/api/v1/auth/members";
const member = { id: "u", username: "asha", name: "Asha", role: "member" };
const household = {
  ...answers,
  "GET /api/v1/auth/status": { ...authStatus, user: member, authenticated: true },
  [`GET ${membersPath}`]: { members: [{ ...member, passkeyCount: 1, hasPassword: false }] },
};

test.each([
  { at: "/overview", shows: "₹555", path: "/api/v1/bootstrap", queryKey: bootstrapQuery.queryKey, routes: answers },
  { at: "/settings#household", shows: "@asha", path: membersPath, queryKey: ["access"], routes: household },
])("a 401 on refresh at $at returns to sign-in and hides the previous data", async ({ at, shows, path, queryKey, routes }) => {
  await open(at, shows, routes);
  mockServer({
    ...answers,
    "GET /api/v1/auth/status": { ...authStatus, loggedIn: false, owner: undefined },
    [`GET ${path}`]: () => Response.json({ error: "Sign in to continue.", code: "unauthorized" }, { status: 401 }),
  });
  await act(() => client.refetchQueries({ queryKey }));
  await screen.findByRole("heading", { name: "Log in" });
  expect(screen.getByText("Your session ended. Log in again.")).toBeTruthy();
  expect(page()).not.toContain(shows);
  expect(screen.queryByRole("region", { name: "Account balances" })).toBeNull();
  expect(screen.queryByText(warning)).toBeNull();
});
