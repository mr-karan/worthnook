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
  categories: [{ categoryId: "c-food", name: "Dining out", ...part(844_000_00, 55) }, { categoryId: "c-rent", name: "Rent", ...part(1_000_00, 2) }],
  payees: [{ payeeName: "Carpenter", ...part(420_000_40, 3) }, { payeeName: null, ...part(1_00) }],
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
  // The empty month keeps its place, and a month reaching past the report's dates links only to its share.
  const months = within(screen.getByRole("heading", { name: "Months" }).closest("section")!);
  expect(months.getAllByRole("listitem").map((node) => node.textContent || within(node).getByRole("link").getAttribute("aria-label")))
    .toEqual([`${monthHeaderLabel("2026-02-25")}: ₹90,000, 1 transaction`, `${monthHeaderLabel("2026-03-25")}: no spending`, `${monthHeaderLabel("2026-04-25")}: ₹7,55,000, 1 transaction`]);
  const first = href(new RegExp("^" + monthHeaderLabel("2026-02-25")));
  expect([first.get("start"), first.get("end")]).toEqual(["2026-03-01", "2026-03-24"]);
  expect([...href(/^See all 57 transactions$/)]).toEqual([["range", "custom"], ["start", "2026-03-01"], ["category", "c-food"], ["metric", "spending"]]);
  expect(href("After ₹12,000 credited back").get("metric")).toBe("refunds");
  // Whole rupees in the list, the exact figure behind it.
  const carpenter = screen.getByRole("link", { name: /^Carpenter/ });
  expect([carpenter.textContent, within(carpenter).getByText("₹4,20,000").title]).toEqual(["Carpenter3 transactions₹4,20,000", "₹4,20,000.40"]);
  expect(href(/^Carpenter/).get("payee")).toBe("Carpenter");
  expect(["Dining out", "Rent"].map((name) => screen.getByRole("link", { name: new RegExp("^" + name) }).textContent)).toEqual(["Dining out>99%₹8,44,000", "Rent<1%₹1,000"]);
  expect(screen.queryByRole("heading", { name: "Largest payments" })).toBeNull();
});

test("a net refund is named, and the other shares never pass 100%", async () => {
  const categories = [{ categoryId: "c-food", name: "Dining out", ...part(300_00) }, { categoryId: "c-rent", name: "Rent", ...part(100_00) }, { categoryId: "c-old", name: "Flights", ...part(-150_00) }];
  serve({ "GET /api/v1/reports/saved/r-1": { report: house, gone: [], totals: { ...totals, spendingCents: 250_00, categories } } });
  renderPage("/reports", <ReportsPage />, "/reports?view=saved&id=r-1");
  await screen.findByRole("heading", { name: "Categories" });
  expect(["Dining out", "Rent", "Flights"].map((name) => screen.getByRole("link", { name: new RegExp("^" + name) }).textContent))
    .toEqual(["Dining out75%₹300", "Rent25%₹100", expect.stringMatching(/^FlightsNet refund/)]);
});

test("with one category and one merchant the report names them once and lists the payments, and one day needs no chart", async () => {
  const one = { ...totals, categories: [totals.categories[0]], payees: [totals.payees[0]], periods: [{ startDate: "2026-05-08", endDate: "2026-05-08", ...part(845_000_00, 57) }] };
  serve({ "GET /api/v1/reports/saved/r-1": { report: house, gone: [], totals: one } });
  renderPage("/reports", <ReportsPage />, "/reports?view=saved&id=r-1");
  await screen.findByRole("heading", { name: "Largest payments" });
  expect(href(new RegExp("^" + formatPeriodDate("2026-05-08"))).get("transaction")).toBe("t-9");
  expect(screen.getByRole("region", { name: "Report total" }).textContent).toContain("57 transactions in Dining out, ");
  expect(screen.queryByRole("heading", { name: /Categories|Merchants|Months|Days/ })).toBeNull();
});

test("a month that dwarfs the rest is cut and its value written out, and a tap shows a figure before it opens", async () => {
  const months = [3, 5, 900, 4, 0].map((lakh, i) => ({ startDate: `2026-0${i + 1}-01`, endDate: `2026-0${i + 1}-28`, ...part(lakh * 1_00_000_00, lakh ? 2 : 0) }));
  serve({ "GET /api/v1/reports/saved/r-1": { report: house, gone: [], totals: { ...totals, periods: months } } });
  renderPage("/reports", <ReportsPage />, "/reports?view=saved&id=r-1");
  await screen.findByText(`One column is cut short so the others stay readable: ${monthHeaderLabel("2026-03-01")}, ₹9,00,00,000.`);
  expect(screen.getByText("₹9Cr")).toBeTruthy();
  const column = (month: string) => screen.getByRole("link", { name: new RegExp("^" + monthHeaderLabel(month)) });
  const bar = (month: string) => parseFloat((column(month).firstElementChild as HTMLElement).style.height);
  expect(column("2026-03-01").querySelector("[data-slot=cut]")).toBeTruthy();
  expect(document.querySelectorAll("[data-slot=cut]")).toHaveLength(1);
  expect(bar("2026-01-01") / bar("2026-02-01")).toBeCloseTo(3 / 5);
  expect(bar("2026-03-01")).toBeGreaterThan(bar("2026-02-01"));

  const tap = () => { const target = column("2026-02-01"); fireEvent.pointerDown(target, { pointerType: "touch" }); return fireEvent.click(target); };
  const value = () => document.querySelector("[data-slot=column-value]")?.textContent;
  expect(value()).toBeUndefined();
  expect(tap()).toBe(false);
  expect(value()).toBe(`₹5,00,000${monthHeaderLabel("2026-02-01")} · 2 transactions`);
  expect(screen.getByRole("heading", { name: "Months" })).toBeTruthy();
  fireEvent.focus(column("2026-04-01"));
  expect(value()).toContain("₹4,00,000");
});

test("the list tells two reports with the same start apart", async () => {
  const row = { gone: [], spendingCents: 1_00, count: 1, startDate: "2026-03-04" };
  serve({ "GET /api/v1/reports/saved": { reports: [
    { ...house, ...row, endDate: "2026-05-20" },
    { ...row, id: "r-2", name: "Trip", filters: { startDate: "2026-03-01", tag: ["Goa", "Beach", "Food", "Cab", "Hotel"] }, endDate: "2026-04-02" },
    { ...row, id: "r-3", name: "All", filters: {}, spendingCents: 0, count: 0, startDate: null, endDate: null },
  ] } });
  renderPage("/reports", <ReportsPage />, "/reports?view=saved");
  const texts = (await screen.findAllByRole("listitem")).map((item) => item.textContent);
  expect(texts[0]).toContain(`Category: Dining out${formatOpenRange("2026-03-01")} · last on ${formatPeriodDate("2026-05-20")}`);
  expect(texts[1]).toContain(`Tag: Goa, Beach, Food and 2 more${formatOpenRange("2026-03-01")} · last on ${formatPeriodDate("2026-04-02")}`);
  expect(texts[2]).toContain("All spendingAll time₹0");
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
