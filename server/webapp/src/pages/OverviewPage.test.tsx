/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { OverviewResponse } from "@/api/overview";
import type { PaceResponse } from "@/api/reports_pace";
import type { Standing } from "@/api/standing";
import type { ShellActions } from "@/components/shell/shellActions";
import { fmtCents } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";

const state = vi.hoisted(() => ({
  connected: true, error: false, loading: false, remoteError: false,
  data: undefined as OverviewResponse | undefined,
  pace: undefined as PaceResponse | undefined,
  standing: undefined as Standing | undefined,
}));
vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => state.connected,
}));
vi.mock("@/api/overview", () => ({ useOverview: () => ({ data: state.data, isLoading: state.loading,
  isError: state.error, error: new Error("Unavailable"), refetch: vi.fn() }) }));
vi.mock("@/api/accounts", () => ({ useAccounts: () => ({ data: [], isError: state.remoteError, refetch: vi.fn() }) }));
vi.mock("@/api/categories", () => ({ useCategories: () => ({ data: [] }), useCategoryGroups: () => ({ data: [] }) }));
vi.mock("@/api/tags", () => ({ useTags: () => ({ data: [] }) }));
// jsdom has no matchMedia; the register asks it one layout question.
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => false }));
vi.mock("@/undo/UndoProvider", () => ({ useUndo: () => ({ trackTxnCategory: vi.fn(), trackTxnEdit: vi.fn() }) }));
vi.mock("@/api/standing", () => ({ useStanding: () => ({ data: state.standing, isLoading: false, isError: false, error: null, refetch: vi.fn() }) }));
vi.mock("@/api/reports_pace", () => ({ useSpendingPace: () => ({ data: state.pace, isLoading: false, error: null }) }));

import { OverviewPage } from "./OverviewPage";
import { formatPeriodDate } from "./overview/periodDates";

function fixture(): OverviewResponse {
  return {
    period: { kind: "month", month: "2026-08", startDate: "2026-08-26", endDate: "2026-09-05", cycleEnd: "2026-09-25", salaryDay: 26,
      today: "2026-09-05", isCurrent: true, previousAsOf: "2026-08-25", nextAsOf: null,
      comparison: { days: 11, shortened: false,
        current: { startDate: "2026-08-26", endDate: "2026-09-05" },
        previous: { startDate: "2026-07-26", endDate: "2026-08-05" } } },
    comparison: { available: true, currentSpendingCents: 8000, previousSpendingCents: 6000, deltaCents: 2000 },
    currencyCode: "INR",
    flows: { grossCents: 10000, refundsCents: 2000, spendingCents: 8000, incomeCents: 50000,
      unclassifiedInflowCents: 0, transfersCents: 0, repaymentsCents: 5000 },
    categories: [{ categoryId: "food", name: "Food", cents: 8000 }], otherCategoryCents: 0, recentActivity: [],
  };
}
type Setup = Standing["setup"];
const SET_UP: Setup = { hasAccount: true, hasAssigned: true, hasTransaction: true };

function standingFixture(setup: Setup = SET_UP): Standing {
  return {
    currencyCode: "INR", month: "2026-08", today: "2026-09-05", nextSalaryDate: "2026-09-26",
    readyToAssign: { cents: 0, state: "assigned" },
    actions: { overspent: { cents: 0, categories: [] }, underfunded: { count: 0, cents: 0 }, cardBills: [] },
    runway: { months: null, averageMonthlySpendingCents: null, basisMonths: 0, ageOfMoneyDays: null },
    netPosition: { assetsCents: 0, debtsCents: 0, netCents: 0 },
    setup,
  };
}

const shell: ShellActions = { openAddAccount: vi.fn(), openLogExpense: vi.fn() };

// This runner exposes no localStorage, so tests install one, or none to prove
// the dismissal survives without it.
function installStorage(storage: Storage | undefined): void {
  Object.defineProperty(window, "localStorage", { configurable: true, writable: true, value: storage });
}

function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => void store.delete(key),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
  };
}

beforeEach(() => {
  Object.assign(state, { connected: true, error: false, loading: false, remoteError: false, data: fixture(), pace: undefined, standing: standingFixture() });
  vi.mocked(shell.openAddAccount).mockClear();
  vi.mocked(shell.openLogExpense).mockClear();
  installStorage(memoryStorage());
});
afterEach(cleanup);
function page() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/overview"]}>
        <Routes>
          <Route element={<Outlet context={shell} />}>
            <Route path="overview" element={<OverviewPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test("an empty ledger shows the first-run steps instead of the dashboard", async () => {
  state.standing = standingFixture({ hasAccount: false, hasAssigned: false, hasTransaction: false });
  const view = page();
  const firstRun = within(screen.getByRole("region", { name: "First steps" }));
  const steps = firstRun.getAllByRole("listitem");
  expect(steps.map((step) => step.querySelector("h3")?.textContent)).toEqual([
    "Add your accounts", "Assign money to categories", "Log an expense or upload a statement",
  ]);
  const add = firstRun.getByRole("button", { name: "Add account" });
  expect(add.className).toContain("bg-primary");
  expect(firstRun.getByRole("link", { name: "Open Plan" }).className).not.toContain("bg-primary");
  expect(firstRun.getByRole("link", { name: "Open Plan" }).getAttribute("href")).toBe("/budget");
  expect(firstRun.getByRole("link", { name: "Upload statement" }).getAttribute("href")).toBe("/import");
  fireEvent.click(add);
  expect(shell.openAddAccount).toHaveBeenCalledTimes(1);
  fireEvent.click(firstRun.getByRole("button", { name: "Log expense" }));
  expect(shell.openLogExpense).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("link", { name: /Spending this month/ })).toBeNull();
  expect(document.querySelector("[data-slot^=standing-]")).toBeNull();
  expect(screen.queryByText(/All money is in categories|No history yet/)).toBeNull();
  await expectNoSeriousAxeViolations(view.container);
});

test("with an account, the open steps sit above a quiet dashboard", () => {
  state.standing = standingFixture({ hasAccount: true, hasAssigned: false, hasTransaction: false });
  page();
  const firstRun = screen.getByRole("region", { name: "First steps" });
  const [accounts, plan] = within(firstRun).getAllByRole("listitem");
  expect(accounts?.getAttribute("data-done")).toBe("true");
  expect(within(firstRun).getByLabelText("Done")).toBeTruthy();
  expect(within(firstRun).queryByRole("button", { name: "Add account" })).toBeNull();
  expect(plan && within(plan).getByRole("link", { name: "Open Plan" }).className).toContain("bg-primary");
  // Before any transaction the period has only zeros, so it does not draw.
  expect(screen.queryByRole("link", { name: /Spending this month/ })).toBeNull();
  expect(screen.queryByText(/This month/)).toBeNull();
  expect(screen.getByText("Runway and Age of Money show after one full month of spending.")).toBeTruthy();
  expect(document.querySelector("[data-slot=overview-pace]")).toBeNull();
  expect(document.querySelector("[data-slot=overview-categories]")).toBeNull();
});

test("a finished setup shows the dashboard and no steps", () => {
  page();
  expect(screen.queryByRole("region", { name: "First steps" })).toBeNull();
  expect(screen.getByRole("link", { name: /Spending this month/ })).toBeTruthy();
  expect(document.querySelector("[data-slot=overview-pace]")).not.toBeNull();
  expect(document.querySelector("[data-slot=overview-categories]")).not.toBeNull();
});

test("Not now hides the steps in this browser and survives blocked storage", () => {
  state.standing = standingFixture({ hasAccount: true, hasAssigned: true, hasTransaction: false });
  page();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("region", { name: "First steps" })).toBeNull();
  cleanup();
  page();
  expect(screen.queryByRole("region", { name: "First steps" })).toBeNull();
  cleanup();

  installStorage(undefined);
  page();
  fireEvent.click(screen.getByRole("button", { name: "Not now" }));
  expect(screen.queryByRole("region", { name: "First steps" })).toBeNull();
});

test("actuals are visible with no Budget drill-down", async () => {
  const view = page();
  const hero = screen.getByRole("link", { name: /Spending this month/ });
  expect(hero.textContent).toContain(fmtCents(8000));
  expect(hero.getAttribute("href")).toBe("/transactions?range=custom&start=2026-08-26&end=2026-09-05&metric=spending");
  expect(screen.getByRole("link", { name: /Food/ }).getAttribute("href")).toContain("metric=spending&category=food");
  expect(screen.queryByText("Planned in budget")).toBeNull();
  expect(screen.queryByText("Unallocated cash")).toBeNull();
  await expectNoSeriousAxeViolations(view.container);
});

test("the spending region owns its comparison and keeps income separate", () => {
  page();
  const spending = screen.getByRole("region", { name: "Spending summary" });
  const comparison = within(spending).getByRole("region", { name: "Spending vs previous month" });
  const income = screen.getByRole("link", { name: /Income/ });
  expect(within(spending).getByRole("link", { name: /Spending this month/ })).toBeTruthy();
  expect(spending.contains(comparison)).toBe(true);
  expect(spending.contains(income)).toBe(false);
  expect(screen.getByRole("heading", { name: "Spending vs last month" })).toBeTruthy();
});

test("remote failures cannot hide actuals or certify All clear", () => {
  state.remoteError = true;
  page();
  expect(screen.getByRole("link", { name: /Spending this month/ }).textContent).toContain(fmtCents(8000));
  expect(screen.queryByText(/all clear/i)).toBeNull();
});

function currentData(): OverviewResponse {
  const data = state.data;
  if (!data) throw new Error("Overview fixture is missing");
  return data;
}

test("refund-only period displays negative net spending, not its absolute value", () => {
  currentData().flows.spendingCents = -2000;
  currentData().flows.grossCents = 0;
  page();
  expect(screen.getByRole("link", { name: /Spending this month/ }).textContent).toContain(fmtCents(-2000));
});

test("unknown activity is not zero and other sections remain independent", () => {
  state.data = undefined;
  state.error = true;
  page();
  expect(screen.queryByRole("link", { name: /Spending this month/ })).toBeNull();
  expect(screen.getByText("Could not load this period.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "This month" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Period type" })).toBeNull();
});

function element(root: ParentNode, selector: string): HTMLElement {
  const target = root.querySelector(selector);
  if (!(target instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
  return target;
}

function fills(panel: Element): string[] {
  return [...panel.querySelectorAll("[data-slot=overview-row-bar]")].map((bar) => bar.getAttribute("data-fill") ?? "");
}

test("category rows show compact bars that repeat their visible amounts", () => {
  currentData().categories = [
    { categoryId: "food", name: "Food", cents: 6000 },
    { categoryId: "travel", name: "Travel", cents: 2000 },
  ];
  currentData().otherCategoryCents = 0;
  currentData().flows.spendingCents = 8000;
  const view = page();
  const panel = element(view.container, "[data-slot=overview-categories]");
  expect(panel.textContent).not.toContain("compare to the largest category");
  // The bar is part of each text link, so it adds no focusable chart controls.
  expect(panel.querySelector("[data-slot=chart]")).toBeNull();
  expect(fills(panel)).toEqual(["0.75", "0.25"]);
  expect(panel.querySelector('[aria-hidden="true"] [tabindex="0"]')).toBeNull();
});

test("a refunded category is labelled a net refund instead of being drawn as spending", async () => {
  currentData().categories = [
    { categoryId: "food", name: "Food", cents: 8000 },
    { categoryId: "travel", name: "Travel", cents: -3000 },
  ];
  currentData().otherCategoryCents = 0;
  currentData().flows.spendingCents = 5000;
  const view = page();
  const panel = element(view.container, "[data-slot=overview-categories]");
  // No invented percentage: shares of ₹50 would have drawn Food at 160%.
  expect(panel.textContent).toContain("compare to the largest category");
  expect(fills(panel)).toEqual(["1"]);
  const travel = [...panel.querySelectorAll("[data-slot=overview-row]")]
    .find((row) => row.textContent?.includes("Travel"));
  if (!travel) throw new Error("Travel row is missing");
  expect(travel.textContent).toContain("Net refund");
  expect(travel.textContent).toContain(fmtCents(-3000));
  await expectNoSeriousAxeViolations(view.container);
});

test("routine calculation rules are disclosed, and material warnings are not", () => {
  currentData().flows.unclassifiedInflowCents = 1500;
  const view = page();
  const explainer = element(view.container, "[data-slot=overview-explainer]");
  // True of every period, so it opens on request.
  const trigger = within(explainer).getByRole("button", { name: "What counts" });
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(explainer.textContent).not.toContain("Transfers and card bill payments");
  fireEvent.click(trigger);
  expect(explainer.textContent).toContain("Transfers and card bill payments are not spending or income");
  // These change what the displayed figures MEAN, so they stay in the open.
  const notices = [...view.container.querySelectorAll("[data-slot=overview-note]")]
    .map((node) => node.textContent ?? "");
  expect(notices.some((text) => text.includes("not classified yet"))).toBe(true);
});

test("other flows appear only when the period contains them", () => {
  currentData().flows = { ...currentData().flows, refundsCents: 0, transfersCents: 0, repaymentsCents: 0 };
  page();
  expect(screen.queryByRole("link", { name: /^Transfers/ })).toBeNull();
  expect(screen.queryByRole("link", { name: /^Refunds/ })).toBeNull();
  expect(screen.getByRole("link", { name: /Spending this month/ })).toBeTruthy();
  expect(screen.getByRole("link", { name: /Income/ }).getAttribute("href")).toContain("metric=income");
});

test("comparison links carry exact equal-length evidence windows", () => {
  page();
  const comparison = within(screen.getByRole("region", { name: "Spending vs previous month" }));
  fireEvent.click(comparison.getByText("First 11 days of each month"));
  expect(comparison.getByText("₹20.00 more than the previous period.")).toBeTruthy();
  expect(comparison.getByRole("link", { name: /Selected period/ }).getAttribute("href"))
    .toBe("/transactions?range=custom&start=2026-08-26&end=2026-09-05&metric=spending");
  expect(comparison.getByRole("link", { name: /Previous period/ }).getAttribute("href"))
    .toBe("/transactions?range=custom&start=2026-07-26&end=2026-08-05&metric=spending");
});

test("unavailable comparisons preserve the hero without a false trend", () => {
  currentData().comparison = { available: false, reason: "Amount exceeds the supported range." };
  page();
  expect(screen.getByRole("link", { name: /Spending this month/ }).textContent).toContain(fmtCents(8000));
  expect(screen.getByText(/Comparison unavailable/)).toBeTruthy();
  expect(screen.queryByText(/than the previous period/)).toBeNull();
});

test("missing prior evidence removes the comparison instead of claiming a trend", () => {
  currentData().comparison = { available: true, currentSpendingCents: 8000, previousSpendingCents: 0, deltaCents: null };
  page();
  expect(screen.getByRole("link", { name: /Spending this month/ }).textContent).toContain(fmtCents(8000));
  expect(screen.queryByRole("region", { name: "Spending vs previous month" })).toBeNull();
  expect(screen.queryByText("Spending vs last month")).toBeNull();
  expect(document.body.textContent).not.toMatch(/than the previous period|%/);
});

test("shorter prior months explicitly separate the comparison from the full hero", () => {
  currentData().period.kind = "month";
  currentData().period.comparison.shortened = true;
  currentData().comparison = { available: true, currentSpendingCents: 3000, previousSpendingCents: 2000, deltaCents: 1000 };
  page();
  expect(screen.getByRole("link", { name: /Spending this month/ }).textContent).toContain(fmtCents(8000));
  fireEvent.click(screen.getByRole("button", { name: /First \d+ days? of each month/ }));
  expect(screen.getByText(/spending figure covers the full period/)).toBeTruthy();
});

test("retained actuals are labelled stale after refresh failure", () => {
  state.error = true;
  page();
  expect(screen.getByText(`Showing the last loaded figures, to ${formatPeriodDate("2026-09-05")}.`)).toBeTruthy();
});

test("people-facing dates use the display format, never ISO", () => {
  page();
  fireEvent.click(screen.getByRole("button", { name: /First \d+ days? of each month/ }));
  const iso = /\d{4}-\d{2}-\d{2}/;
  expect(screen.getByRole("navigation", { name: "Month" }).textContent).not.toMatch(iso);
  expect(screen.getByRole("region", { name: "Period totals" }).textContent).not.toMatch(iso);
  expect(screen.getByRole("link", { name: /Income/ }).textContent).toContain(`Through ${formatPeriodDate("2026-09-05")}`);
});

test("an empty month does not manufacture an attention task or certify the ledger", () => {
  page();
  expect(screen.queryByRole("complementary", { name: "Decisions" })).toBeNull();
  expect(screen.queryByText(/all clear/i)).toBeNull();
  expect(screen.queryByRole("region", { name: "Account position" })).toBeNull();
  expect(screen.getByRole("link", { name: "Accounts" }).getAttribute("href")).toBe("/accounts");
});

function pace(latest: PaceResponse["latest"]): PaceResponse {
  return {
    period: fixture().period, latest, previous: { startDate: "2026-07-26", endDate: "2026-08-25" }, medianPeriodCount: 6,
    days: Array.from({ length: 31 }, (_, index) => ({
      day: index + 1, date: `2026-09-${String(index + 1).padStart(2, "0")}`,
      currentCents: index < 11 ? (index + 1) * 700 : null, previousCents: index * 500, medianCents: index * 550,
    })),
  };
}

test("the pace caption states the server's gap to the usual pace, in words", () => {
  state.pace = pace({ day: 11, spentCents: 8000, usualCents: 6000, deltaCents: 2000 });
  const view = page();
  const panel = element(view.container, "[data-slot=overview-pace]");
  expect(panel.textContent).toContain(`Day 11: ${fmtCents(8000, { wholeUnits: true })} spent, ${fmtCents(2000, { wholeUnits: true })} above usual.`);
  // Current, previous and the six-period median.
  expect(panel.querySelectorAll(".recharts-line")).toHaveLength(3);
});

test("a pace below usual says below, and missing history claims no pace", () => {
  state.pace = pace({ day: 11, spentCents: 8000, usualCents: 9000, deltaCents: -1000 });
  const below = page();
  expect(below.container.textContent).toContain(`${fmtCents(1000, { wholeUnits: true })} below usual.`);
  cleanup();
  state.pace = pace({ day: 11, spentCents: 8000, usualCents: null, deltaCents: null });
  const none = page();
  const caption = none.container.querySelector("[data-slot=overview-pace] p")?.textContent ?? "";
  expect(caption).toContain("Not enough history for a usual pace");
  expect(caption).not.toMatch(/above|below/);
});

test("Other categories shows its amount without linking to an unbounded remainder", () => {
  currentData().categories = [{ categoryId: "food", name: "Food", cents: 6000 }];
  currentData().otherCategoryCents = 2000;
  currentData().flows.spendingCents = 8000;
  page();
  const row = screen.getByText("Other categories").closest("[data-slot=overview-row]");
  expect(row?.tagName).toBe("DIV");
  expect(row?.textContent).toContain(fmtCents(2000));
  expect(screen.getByRole("link", { name: /Food/ }).getAttribute("href")).toContain("category=food");
});

test("the recent activity card spans the section instead of shrinking to its content", () => {
  currentData().recentActivity = [{ id: "coffee", date: "2026-09-04", occurredAt: null, payeeName: "Blue Tokai",
    amountCents: -32000, notes: null, accountId: "savings", categoryId: null, transferGroupId: null, cleared: true, tags: [] }];
  page();
  const section = screen.getByRole("region", { name: "Recent activity" });
  expect(within(section).getByRole("button", { name: "Transaction details for Blue Tokai" })).toBeTruthy();
  expect(within(section).getByRole("link", { name: "View all activity" })).toBeTruthy();
});
