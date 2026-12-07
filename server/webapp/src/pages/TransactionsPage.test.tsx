/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Transaction } from "@/lib/types";
import { authStatus, bootstrap, type Call, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { TransactionsPage } from "./TransactionsPage";

const row = (overrides: Partial<Transaction>): Transaction => ({
  id: "t-1", accountId: "a-hdfc", categoryId: null, payeeName: "Swiggy", amountCents: -340_00, date: "2026-12-05", occurredAt: null,
  notes: null, cleared: true, origin: "manual", transferAccountId: null, transferGroupId: null, recurrenceId: null,
  createdAt: 1, updatedAt: 1, ...overrides,
});

const rows = [
  row({}),
  row({ id: "t-2", payeeName: "Salary", amountCents: 90_000_00, date: "2026-12-01", categoryId: null }),
];

const totals = {
  inflowCents: 90_000_00, outflowCents: -340_00, netCents: 89_660_00, metricCents: null, entryCount: 2, uncategorizedCount: 1,
  groupNets: [{ key: "2026-12-05", netCents: -340_00, startDate: "2026-12-05", endDate: "2026-12-05" }],
  monthNets: [{ key: "2026-12", netCents: 89_660_00, startDate: "2026-12-01", endDate: "2026-12-31" }],
};

const METRIC: Record<string, number> = { income: 90_000_00, spending: 340_00, refunds: 0 };

function search(call: Call) {
  const params = new URL(call.path, "https://worthnook.test").searchParams;
  const metric = params.get("metric");
  return metric
    ? { transactions: [], nextCursor: null, totals: { ...totals, metricCents: METRIC[metric] ?? 0 } }
    : { transactions: rows, nextCursor: null, totals };
}

beforeEach(() => stubMatchMedia((query) => query === "(min-width: 40rem)"));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function serve(extra: Record<string, unknown> = {}) {
  return mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "GET /api/v1/payees": { payees: [] },
    "GET /api/v1/budget/plan": bootstrap.budget,
    "GET /api/v1/transactions/search": search,
    ...extra,
  });
}

test("the register lists this month's rows under the server's summary strip", async () => {
  const calls = serve();
  renderPage("/transactions", <TransactionsPage />);

  expect(await screen.findByRole("button", { name: "Transaction details for Swiggy" })).toBeTruthy();
  const strip = screen.getByRole("region", { name: "Register totals" });
  await waitFor(() => expect(within(strip).getByText("₹90,000.00")).toBeTruthy());
  expect(within(strip).getByText("₹340.00")).toBeTruthy();
  expect(within(strip).getByText("1 needs a category")).toBeTruthy();
  const listing = calls.find((call) => call.path.startsWith("/api/v1/transactions/search") && call.path.includes("totals=register") && !call.path.includes("metric"));
  expect(listing?.path).toContain("startDate=2026-12-01");
  expect(listing?.path).toContain("endDate=2026-12-31");
});

test("picking a category from the row saves it on the transaction", async () => {
  const calls = serve({ "PATCH /api/v1/transactions/t-1": { transaction: row({ categoryId: "c-food" }) } });
  renderPage("/transactions", <TransactionsPage />);

  await screen.findByRole("button", { name: "Transaction details for Swiggy" });
  fireEvent.click(screen.getAllByRole("button", { name: "Uncategorised" })[0]!);
  fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));

  await waitFor(() => expect(calls.find((call) => call.method === "PATCH")).toEqual({
    method: "PATCH", path: "/api/v1/transactions/t-1", body: { categoryId: "c-food" },
  }));
});

test("an account link scopes the register and shows its working balance", async () => {
  const calls = serve();
  renderPage("/transactions", <TransactionsPage />, "/transactions?accounts=a-hdfc&range=year");

  expect(await screen.findByRole("heading", { name: "HDFC Savings" })).toBeTruthy();
  expect(screen.getByText("Working balance")).toBeTruthy();
  await waitFor(() => expect(calls.some((call) => call.path.includes("accountId=a-hdfc"))).toBe(true));
  expect(calls.some((call) => call.path.includes("metric="))).toBe(false);
});
