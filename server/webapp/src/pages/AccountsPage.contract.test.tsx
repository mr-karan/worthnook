/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { User } from "@/lib/types";
import { SessionProvider } from "@/hooks/useSession";
import { AccountsPage } from "./AccountsPage";

const boundary = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  session: vi.fn<() => Promise<User | null>>(),
  narrow: false,
}));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...original,
    api: { ...original.api, get: boundary.get },
    authApi: { ...original.authApi, session: boundary.session },
  };
});

const account = {
  id: "checking",
  name: "Everyday checking",
  kind: "checking",
  openingBalanceCents: 0,
  reconciledBalanceCents: null,
  reconciledAt: null,
  balanceCents: 12_480_00,
  currencyCode: "INR",
  balancePlanCents: 12_480_00,
  onBudget: true,
  archived: false,
  sortOrder: 1,
  ownerUserId: null,
  statementDay: null,
  paymentDueDay: null,
};

const gold = {
  ...account, id: "gold", name: "Gold", kind: "asset", balanceCents: 2_50_000_00, onBudget: false, sortOrder: 2,
};
const lent = {
  ...account, id: "lent", name: "Loan from Asha", kind: "liability", balanceCents: -40_000_00, onBudget: false, sortOrder: 3,
};

const netPosition = {
  asOf: "2026-08-21", assetsCents: 2_62_480_00, debtsCents: 40_000_00, netCents: 2_22_480_00,
  accounts: [],
  months: [
    { month: "2026-06", asOf: "2026-07-25", assetsCents: 0, debtsCents: 0, netCents: 2_00_000_00 },
    { month: "2026-07", asOf: "2026-08-21", assetsCents: 2_62_480_00, debtsCents: 40_000_00, netCents: 2_22_480_00 },
  ],
};

beforeEach(() => {
  boundary.session.mockResolvedValue({ id: "person", name: "Dev", username: "dev" });
  boundary.get.mockImplementation((path) => {
    const url = new URL(path, "https://worthnook.invalid");
    if (url.pathname === "/api/v1/accounts") return Promise.resolve({ accounts: [account, gold, lent] });
    if (url.pathname === "/api/v1/net-position") return Promise.resolve(netPosition);
    if (url.pathname === "/api/v1/overview") return Promise.resolve({ period: {
      today: "2026-08-21", month: "2026-07", startDate: "2026-07-26", endDate: "2026-08-21", cycleEnd: "2026-08-25",
    } });
    if (url.pathname === "/api/v1/transactions/search") {
      return Promise.resolve({ totals: [{ accountId: "checking", entries: 2, spentCents: 57_285_00 }] });
    }
    throw new Error(`Unexpected GET ${url.pathname}`);
  });
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: boundary.narrow && query === "(max-width: 55rem)",
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  boundary.get.mockReset();
  boundary.session.mockReset();
  boundary.narrow = false;
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SessionProvider><MemoryRouter><AccountsPage /></MemoryRouter></SessionProvider>
    </QueryClientProvider>,
  );
}

const spendName = "Spent this month in Everyday checking, ₹57,285.00, 2 transactions";

test("wide: account name opens all history and spend has its own amount link", async () => {
  const view = mount();
  const table = await screen.findByRole("table");
  expect(screen.getByRole("heading", { name: "Accounts", level: 1 })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();
  expect(within(table).getAllByRole("columnheader").map((head) => head.textContent))
    .toEqual(["Account", "Spent this month", "Balance", "Account actions"]);
  const name = within(table).getByRole("link", { name: /Everyday checking/ });
  expect(name.getAttribute("href")).toBe("/transactions?accounts=checking&range=all");
  const spend = await screen.findByRole("link", { name: spendName });
  expect(spend.textContent).toContain("₹57,285.00");
  const row = spend.closest("tr");
  if (!(row instanceof HTMLElement)) throw new Error("Account row not found");
  expect(within(row).getByRole("button", { name: "Reconcile Everyday checking" })).toBeTruthy();
  expect(within(row).getByRole("button", { name: "Owner and billing for Everyday checking" })).toBeTruthy();
  expect(view.container.textContent).toContain("12,480.00");
});

test("phone: full account figures stay visible with one overflow action", async () => {
  boundary.narrow = true;
  mount();
  const region = await screen.findByRole("region", { name: "Bank and cash" });
  const name = within(region).getByRole("link", { name: /Everyday checking/ });
  expect(name.getAttribute("href")).toBe("/transactions?accounts=checking&range=all");
  const spend = await screen.findByRole("link", { name: spendName });
  expect(spend.textContent).toContain("₹57,285.00");
  expect(within(region).getAllByText("₹12,480.00")).toHaveLength(2);
  fireEvent.click(within(region).getByRole("button", { name: "Actions for Everyday checking" }));
  expect(screen.getByRole("menuitem", { name: "Owner and billing" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Reconcile" })).toBeTruthy();
});

test("spending counts the month to date, not the rest of the configured month", async () => {
  const view = mount();
  const spend = await screen.findByRole("link", { name: spendName });
  const search = boundary.get.mock.calls.map(([path]) => new URL(path, "https://worthnook.invalid"))
    .find((url) => url.pathname === "/api/v1/transactions/search");
  expect(search?.searchParams.get("startDate")).toBe("2026-07-26");
  expect(search?.searchParams.get("endDate")).toBe("2026-08-21");
  const evidence = new URL(spend.getAttribute("href") ?? "", "https://worthnook.invalid");
  expect(evidence.searchParams.get("start")).toBe("2026-07-26");
  expect(evidence.searchParams.get("end")).toBe("2026-08-21");
  expect(view.container.querySelector("[data-slot=accounts-month-range]")?.textContent)
    .toBe("Jul 26 – Aug 25, 2026 · Through Aug 21, 2026");
});

test("tracking accounts form their own group and take a balance update, not a reconcile", async () => {
  mount();
  const table = await screen.findByRole("table");
  const goldRow = within(table).getByRole("link", { name: /Gold/ }).closest("tr");
  const lentRow = within(table).getByRole("link", { name: /Loan from Asha/ }).closest("tr");
  if (!(goldRow instanceof HTMLElement) || !(lentRow instanceof HTMLElement)) throw new Error("Tracking rows not found");
  expect(within(table).getByText("Tracking")).toBeTruthy();
  expect(within(goldRow).getByRole("button", { name: "Update balance of Gold" })).toBeTruthy();
  expect(within(goldRow).queryByRole("button", { name: "Reconcile Gold" })).toBeNull();
  // A liability is money owed, its normal state, so it reads as owed.
  expect(lentRow.textContent).toContain("₹40,000.00 owed");

  fireEvent.click(within(lentRow).getByRole("button", { name: "Update balance of Loan from Asha" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByLabelText(/Amount owed today/)).toBeTruthy();
  expect(dialog.textContent).toContain("Owed now: ₹40,000.00");
});

test("the net position shows the server's figures", async () => {
  const view = mount();
  const section = await screen.findByRole("region", { name: "Net position" });
  const slot = (name: string) => view.container.querySelector(`[data-slot=${name}]`)?.textContent;
  // The headline sets its minor digits apart, so it is read as one text run.
  await waitFor(() => expect(slot("net-position-net")).toBe("₹2,22,480.00"));
  expect(slot("net-position-assets")).toBe("₹2,62,480.00");
  expect(slot("net-position-debts")).toBe("₹40,000.00");
  // A past month-end is named as a net position, never read as the date a balance was typed.
  expect(section.textContent).toContain("Net position on Jul 25, 2026: ₹2,00,000.00");
});

test("each account type has the one name the Add account dialog uses", async () => {
  mount();
  await screen.findByRole("table");
  const kinds = [...document.querySelectorAll("[data-slot=account-kind]")].map((node) => node.textContent);
  expect(kinds).toEqual(["Current account", "Asset", "Liability"]);
});
