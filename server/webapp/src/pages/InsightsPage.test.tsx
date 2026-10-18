/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import type { BreakdownReport, IncomeExpenseReport, NetWorthReport } from "@/api/insights";
import { fmtCents } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { InsightsPage } from "./InsightsPage";

const http = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>() }));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return { ...original, api: { ...original.api, get: http.get } };
});
vi.mock("@/hooks/useSession", () => ({ useSignedIn: () => true }));

afterEach(() => {
  cleanup();
  http.get.mockReset();
});

const header = { startMonth: "2026-07", endMonth: "2026-10", startDate: "2026-07-01", endDate: "2026-10-31", monthCount: 4, dayCount: 123 };
const months = ["2026-07", "2026-08", "2026-09", "2026-10"].map((month) => ({ month, startDate: `${month}-01`, endDate: `${month}-28` }));

const breakdown: BreakdownReport = {
  ...header, grossCents: 23_089_700, refundsCents: 100_000, spendingCents: 22_989_700,
  categories: [
    { categoryId: "rent", name: "Rent", groupId: "bills", groupName: "Bills", spendingCents: 16_000_000, transactionCount: 4, share: 0.696 },
    { categoryId: "groceries", name: "Groceries", groupId: "everyday", groupName: "Everyday", spendingCents: 6_989_700, transactionCount: 5, share: 0.304 },
  ],
  groups: [
    { groupId: "bills", name: "Bills", spendingCents: 16_000_000, share: 0.696 },
    { groupId: "everyday", name: "Everyday", spendingCents: 6_989_700, share: 0.304 },
  ],
  stats: {
    averageMonthlyCents: 5_747_425, averageDailyCents: 186_908,
    mostFrequentCategory: { categoryId: "groceries", name: "Groceries", transactionCount: 5 },
    largestOutflow: { transactionId: "t1", date: "2026-10-05", payeeName: "Landlord", categoryId: "rent", categoryName: "Rent", amountCents: -4_000_000 },
  },
};

const line = (cents: number) => ({ cells: [cents, cents, cents, cents], averageCents: cents, totalCents: cents * 4 });
const incomeExpense: IncomeExpenseReport = {
  ...header, months,
  income: { rows: [{ categoryId: "salary", name: "Salary", groupId: "income", groupName: "Income", ...line(15_000_000) }], totals: line(15_000_000) },
  expenses: {
    groups: [{ groupId: "everyday", name: "Everyday", ...line(810_000), categories: [{ categoryId: "groceries", name: "Groceries", ...line(810_000) }] }],
    totals: line(810_000),
  },
  netIncome: line(14_190_000),
};

const netWorth: NetWorthReport = {
  ...header, asOf: "2026-10-18", assetsCents: 70_315_300, debtsCents: 8_105_000, netCents: 62_210_300,
  months: months.map((month) => ({ month: month.month, asOf: month.endDate, assetsCents: 70_315_300, debtsCents: 8_105_000, netCents: 62_210_300, changeCents: 0 })),
};

function serve(path: string): Promise<unknown> {
  if (path.startsWith("/api/v1/month")) return Promise.resolve({ currentMonth: "2026-10" });
  if (path === "/api/v1/categories") return Promise.resolve({ categories: [{ id: "groceries", name: "Groceries", groupId: "everyday", sortOrder: 0 }] });
  if (path === "/api/v1/category-groups") return Promise.resolve({ groups: [{ id: "everyday", name: "Everyday", sortOrder: 0 }] });
  if (path === "/api/v1/accounts") return Promise.resolve({ accounts: [] });
  if (path.startsWith("/api/v1/reports/period")) return Promise.resolve({ unreviewedSpendingCents: 0 });
  if (path.startsWith("/api/v1/reports/breakdown")) return Promise.resolve(breakdown);
  if (path.startsWith("/api/v1/reports/income-expense")) return Promise.resolve(incomeExpense);
  if (path.startsWith("/api/v1/reports/net-worth")) return Promise.resolve(netWorth);
  return Promise.reject(new Error(`unexpected ${path}`));
}

function mount(search: string) {
  http.get.mockImplementation(serve);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/insights${search}`]}><InsightsPage /></MemoryRouter></QueryClientProvider>);
}

test("Spending Breakdown shows the server's figures and stat lines, with filters in the request", async () => {
  const view = mount("?range=custom&from=2026-07&to=2026-10&categoryId=groceries");
  const ranked = await screen.findByRole("list", { name: "Spending by category" });
  expect(within(ranked).getByText(fmtCents(16_000_000))).toBeTruthy();
  expect(screen.getByText(fmtCents(5_747_425))).toBeTruthy();
  expect(screen.getByText(fmtCents(186_908))).toBeTruthy();
  expect(screen.getByText("Landlord")).toBeTruthy();
  expect(screen.getByText("5 transactions")).toBeTruthy();
  expect(http.get).toHaveBeenCalledWith("/api/v1/reports/breakdown?startMonth=2026-07&endMonth=2026-10&categoryId=groceries");
  expect(screen.getByRole("link", { name: "Spending Breakdown" }).getAttribute("aria-current")).toBe("page");
  await expectNoSeriousAxeViolations(view.container);
});

test("Income v Expense collapses a group's categories under its subtotal", async () => {
  mount("?report=income-expense&range=custom&from=2026-07&to=2026-10");
  const toggle = await screen.findByRole("button", { name: "Everyday" });
  expect(screen.getByRole("cell", { name: "Groceries" })).toBeTruthy();
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("cell", { name: "Groceries" })).toBeNull();
  expect(screen.getByRole("cell", { name: "Net income" })).toBeTruthy();
});

test("Net Worth fades the category filter and leaves categories out of its request", async () => {
  mount("?report=net-worth&range=custom&from=2026-07&to=2026-10&categoryId=groceries");
  await screen.findByRole("table", { name: "Net worth by month" });
  expect(screen.getByRole("button", { name: /^Categories:/ }).hasAttribute("disabled")).toBe(true);
  expect(http.get).toHaveBeenCalledWith("/api/v1/reports/net-worth?startMonth=2026-07&endMonth=2026-10");
});
