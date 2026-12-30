import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { vi } from "vitest";

import { Toaster } from "@/components/ui/toast";
import { keepFocus } from "@/lib/keepFocus";
import { setActiveCurrencyMetadata } from "@/lib/money";
import type { AuthStatus, Bootstrap, BudgetPlan, BillsSummary } from "@/lib/types";
import { UndoProvider } from "@/undo/UndoProvider";

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Handler = (call: Call, init: RequestInit) => unknown;

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

/** Routes `fetch` by "METHOD /path"; an unrouted request fails the test loudly, as a 404 from the real server would. */
export function mockServer(routes: Record<string, unknown | Handler>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), "https://worthnook.test");
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) as unknown : undefined;
    const call = { method, path: url.pathname + url.search, body };
    calls.push(call);
    const route = routes[`${method} ${url.pathname}`];
    if (route === undefined) return json({ error: `No route for ${method} ${url.pathname}`, code: "not_found" }, 404);
    const value = typeof route === "function" ? await (route as Handler)(call, init) : route;
    return value instanceof Response ? value : json(value);
  });
  return calls;
}

/** jsdom has neither; popovers and cmdk measure with ResizeObserver and scroll items into view. */
export function stubMatchMedia(matches: (query: string) => boolean = () => false) {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView ??= () => undefined;
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: matches(query), media: query, onchange: null, addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true,
  }));
}

export const shellActions = { openAddAccount: vi.fn(), openLogExpense: vi.fn() };

/** One page under the providers the app mounts, at `route`. */
export function renderPage(path: string, element: ReactNode, route = path) {
  setActiveCurrencyMetadata("INR", 2);
  keepFocus();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Toaster>
        <UndoProvider>
          <MemoryRouter initialEntries={[route]}>
            <Routes>
              <Route element={<Outlet context={shellActions} />}>
                <Route path={path} element={element} />
              </Route>
            </Routes>
          </MemoryRouter>
        </UndoProvider>
      </Toaster>
    </QueryClientProvider>,
  );
}

export const authStatus: AuthStatus = {
  setupRequired: false, loggedIn: true, owner: { username: "karan", name: "Karan" },
  currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "Asia/Kolkata", currencyLocked: true, aiEnabled: true,
};

export const plan: BudgetPlan = {
  month: "2026-12",
  period: { startDate: "2026-12-01", endDate: "2026-12-31", elapsedDays: 6, totalDays: 31 },
  readyToAssign: 12_500_00,
  readyToAssignParts: { cashCents: 40_000_00, availableCents: 27_500_00, creditOverspentCents: 0, laterAssignedCents: 0 },
  totals: { assignedCents: 30_000_00, activityCents: -3_000_00, spendingCents: 3_000_00, monthLeftCents: 27_000_00, availableCents: 27_500_00 },
  targetsNeededCents: 0,
  underfundedCents: 0,
  groups: [{
    groupId: "g-bills", groupName: "Bills",
    totals: { assignedCents: 30_000_00, activityCents: -3_000_00, spendingCents: 3_000_00, monthLeftCents: 27_000_00, availableCents: 27_500_00 },
    categories: [
      { categoryId: "c-rent", categoryName: "Rent", assignedCents: 25_000_00, activityCents: 0, availableCents: 25_000_00, spendingCents: 0,
        monthLeftCents: 25_000_00, upcomingCents: 25_000_00, isCreditCardPayment: false, cashOverspentCents: 0, creditOverspentCents: 0,
        target: null, targetProgress: null, status: "funded", spend: { budgetCents: 25_000_00, percent: 0, state: "under" } },
      { categoryId: "c-food", categoryName: "Dining out", assignedCents: 5_000_00, activityCents: -5_500_00, availableCents: -500_00, spendingCents: 5_500_00,
        monthLeftCents: -500_00, upcomingCents: 0, isCreditCardPayment: false, cashOverspentCents: 500_00, creditOverspentCents: 0,
        target: null, targetProgress: null, status: "overspent", spend: { budgetCents: 5_000_00, percent: 110, state: "over" } },
    ],
  }],
};

const account = { openingBalanceCents: 0, statementDay: null, paymentDueDay: null, archived: false, createdAt: 0, unclearedBalanceCents: 0, futureCount: 0, entryCount: 3 };

export const bills: BillsSummary = {
  month: "2026-12", today: "2026-12-06", period: { startDate: "2026-12-01", endDate: "2026-12-31" },
  totals: { committedCents: 26_499_00, unpaidCents: 26_000_00, paidCents: 499_00, overdueCents: 0, dueSoonCents: 25_000_00, upcomingCents: 1_000_00 },
  dueSoon: [], upcoming: [], paidThisMonth: [], otherBills: [], reminders: [],
};

export const bootstrap: Bootstrap = {
  settings: { currencyCode: "INR", minorDigits: 2, salaryDay: 1, timezone: "Asia/Kolkata", aiEnabled: true },
  owner: { id: "owner", username: "karan", name: "Karan" },
  today: "2026-12-06",
  month: "2026-12",
  period: plan.period,
  accounts: [
    { ...account, id: "a-hdfc", name: "HDFC Savings", kind: "savings", last4: "4321", sortOrder: 0, balanceCents: 40_000_00, clearedBalanceCents: 40_000_00, upcomingBalanceCents: 40_000_00 },
    { ...account, id: "a-card", name: "Amex", kind: "credit_card", last4: "1005", sortOrder: 1, balanceCents: -3_000_00, clearedBalanceCents: -3_000_00, upcomingBalanceCents: -3_000_00 },
  ],
  cardCategories: { "pay-amex": "a-card" },
  categoryGroups: [{ id: "g-bills", name: "Bills", isIncome: false, isInvesting: false, sortOrder: 0 }],
  categories: [
    { id: "c-rent", groupId: "g-bills", name: "Rent", color: null, icon: null, hidden: false, sortOrder: 0 },
    { id: "c-food", groupId: "g-bills", name: "Dining out", color: null, icon: null, hidden: false, sortOrder: 1 },
  ],
  budget: plan,
  bills,
  recentTransactions: [],
};
