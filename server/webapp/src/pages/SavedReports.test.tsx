/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ReportFilters } from "@/api/savedReports";
import { bootstrap, type Call, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { reportActivityUrl } from "./reports/reportFilters";
import { ReportsPage } from "./ReportsPage";
import { formatOpenRange, formatPeriodDate } from "./overview/periodDates";
import { monthHeaderLabel, parseRegisterUrlFilters } from "./transactions/filters";
import { TransactionsPage } from "./TransactionsPage";

beforeEach(() => stubMatchMedia((query) => query === "(min-width: 40rem)"));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const house = { id: "r-1", name: "House", filters: { categoryId: ["c-food"], startDate: "2026-03-01" } as ReportFilters };
const part = (spendingCents: number, count = 1) => ({ spendingCents, count });
const totals = {
  ...part(845_000_00, 57), refundsCents: 12_000_00, startDate: "2026-03-04", endDate: "2026-05-20",
  categories: [{ categoryId: "c-food", name: "Dining out", ...part(845_000_00, 57) }],
  payees: [{ payeeName: "Carpenter", ...part(420_000_00) }, { payeeName: null, ...part(1_00) }],
  periods: [{ startDate: "2026-02-25", endDate: "2026-03-24", ...part(90_000_00) }, { startDate: "2026-03-25", endDate: "2026-04-24", ...part(0, 0) }, { startDate: "2026-04-25", endDate: "2026-05-24", ...part(755_000_00) }],
  largest: [{ id: "t-9", date: "2026-05-08", payeeName: "Carpenter", amountCents: -180_000_00 }],
};
const serve = (routes: Record<string, unknown>) => mockServer({
  "GET /api/v1/bootstrap": bootstrap, "GET /api/v1/accounts": { accounts: bootstrap.accounts }, "GET /api/v1/payees": { payees: [] },
  "GET /api/v1/transactions/search": { transactions: [], nextCursor: null }, ...routes,
});
const href = (name: string | RegExp) => new URLSearchParams(screen.getByRole("link", { name }).getAttribute("href")!.split("?")[1]);

test("a report shows its period, what it found, and links each figure to its own rows", async () => {
  serve({ "GET /api/v1/reports/saved": { reports: [{ ...house, gone: [], spendingCents: 845_000_00, count: 57 }] }, "GET /api/v1/reports/saved/r-1": { report: house, gone: [], totals } });
  renderPage("/reports", <ReportsPage />, "/reports?view=saved");
  fireEvent.click(await screen.findByRole("link", { name: /House/ }));
  expect(await screen.findByText(`${formatOpenRange("2026-03-01")} · Category: Dining out`)).toBeTruthy();
  expect(screen.getByText((_, node) => node?.tagName === "P" && node.textContent!.startsWith(`57 transactions, ${formatOpenRange("2026-03-04", "2026-05-20")}`))).toBeTruthy();
  // The empty month stays in the list, and a month reaching past the report's dates links only to its share.
  const months = within(screen.getByRole("heading", { name: "Months" }).closest("section")!);
  expect(months.getAllByText(/2026$/).map((node) => node.textContent)).toEqual(["2026-02-25", "2026-03-25", "2026-04-25"].map(monthHeaderLabel));
  const first = href(new RegExp("^" + monthHeaderLabel("2026-02-25")));
  expect([first.get("start"), first.get("end")]).toEqual(["2026-03-01", "2026-03-24"]);
  expect([...href(/^See all 57 transactions$/)]).toEqual([["range", "custom"], ["start", "2026-03-01"], ["category", "c-food"], ["metric", "spending"]]);
  expect(href(/refunded$/).get("metric")).toBe("refunds");
  expect(href(/Carpenter.*4,20,000/).get("payee")).toBe("Carpenter");
  expect(href(new RegExp("^" + formatPeriodDate("2026-05-08"))).get("transaction")).toBe("t-9");
});

test("a report whose filter is gone says so and shows no total", async () => {
  const report = { ...house, filters: { categoryId: ["c-gone"], filterPayee: ["Painter"] } };
  const gone = [{ filter: "categoryId", value: "c-gone", name: "Interiors" }, { filter: "filterPayee", value: "Painter", name: "Painter" }];
  serve({ "GET /api/v1/reports/saved": { reports: [{ ...report, gone, spendingCents: null, count: null }] }, "GET /api/v1/reports/saved/r-1": { report, gone, totals: null } });
  renderPage("/reports", <ReportsPage />, "/reports?view=saved");
  fireEvent.click(await screen.findByRole("link", { name: /House.*A filter is gone/ }));
  expect(await screen.findByText("The category Interiors was deleted.")).toBeTruthy();
  expect(screen.getByText("No transaction has the payee Painter any more.")).toBeTruthy();
  expect(screen.getByText("All time · Category: Interiors (deleted) · Payee: Painter")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Report total" })).toBeNull();
  // The gone filter stays in place, so Activity lists nothing instead of everything.
  expect(href("Edit filters").getAll("category")).toEqual(["c-gone"]);
});

test("Save as report keeps Activity's filters and the period chosen, and refuses a filter a report cannot hold", async () => {
  const calls = serve({ "POST /api/v1/reports/saved": Response.json({ report: { ...house, id: "r-2" } }, { status: 201 }) });
  renderPage("/transactions", <TransactionsPage />, "/transactions?range=custom&start=2026-11-02&end=2026-11-09&category=c-food&except=c-rent&accounts=a-hdfc&payee=Cafe&q=goa&status=cleared");
  const save = await screen.findByRole("button", { name: "Save as report" });
  fireEvent.click(save);
  expect((await screen.findByRole("alert")).textContent).toContain("Cleared");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Remove Status: Cleared filter/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save as report" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: " Goa " } });
  const period = screen.getByLabelText<HTMLSelectElement>("Period");
  expect([...period.options].map((option) => option.text)).toEqual([formatOpenRange("2026-11-02", "2026-11-09"), formatOpenRange("2026-11-02"), "All time"]);
  fireEvent.change(period, { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toEqual({ name: "Goa", filters: {
    query: "goa", accountId: ["a-hdfc"], categoryId: ["c-food"], excludeCategoryId: ["c-rent"], filterPayee: ["Cafe"], startDate: "2026-11-02",
  } }));
});

test("Update report replaces the filters and keeps an open end, and Activity asks for the same rows", async () => {
  const calls = serve({ "GET /api/v1/reports/saved/r-1": { report: house, gone: [], totals }, "PATCH /api/v1/reports/saved/r-1": { report: house } });
  renderPage("/transactions", <TransactionsPage />, reportActivityUrl(house.filters, { report: "r-1" }));
  expect(await screen.findByText("Filters of House")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save as report" })).toBeNull();
  const search = calls.find((call: Call) => call.path.startsWith("/api/v1/transactions/search"))!.path;
  expect(search).toContain("startDate=2026-03-01&endDate=9999-12-31");
  fireEvent.click(screen.getByRole("button", { name: "Update report" }));
  await waitFor(() => expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ filters: house.filters }));
});

test("a report's link carries every filter back to Activity", () => {
  const filters: ReportFilters = { query: "a&b", accountId: ["a", "b"], categoryId: ["c"], excludeCategoryId: ["d", "e"], filterPayee: ["Tea, coffee", "X"], uncategorised: true };
  const params = new URLSearchParams(reportActivityUrl(filters).split("?")[1]);
  expect(parseRegisterUrlFilters(params)).toMatchObject({ searchInput: "a&b", accountIds: ["a", "b"], categoryIds: ["c"], exceptCategoryIds: ["d", "e"], payeeNames: ["Tea, coffee", "X"] });
  expect([params.get("range"), params.get("uncat")]).toEqual(["all", "1"]);
  expect(new URLSearchParams(reportActivityUrl({ excludeCategoryId: ["d"] }, { categoryId: null }).split("?")[1]).get("uncat")).toBe("1");
});
