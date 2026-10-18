/** @vitest-environment jsdom */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, test, vi } from "vitest";

import { AccountsPage } from "@/pages/AccountsPage";
import { expectNoSeriousAxeViolations } from "./accessibility";

const accountData = vi.hoisted(() => ({
  accounts: [
    {
      id: "checking",
      name: "Everyday checking",
      kind: "checking",
      openingBalanceCents: 10_000_00,
      reconciledBalanceCents: 12_480_00,
      reconciledAt: 1_724_486_400_000,
      balanceCents: 12_480_00,
      onBudget: true,
      archived: false,
      sortOrder: 1,
    },
    {
      id: "card",
      name: "Synthetic Card",
      kind: "credit_card",
      openingBalanceCents: 0,
      reconciledBalanceCents: -800_00,
      reconciledAt: 1_724_486_400_000,
      balanceCents: -800_00,
      onBudget: true,
      archived: false,
      sortOrder: 2,
    },
    {
      id: "gold",
      name: "Gold",
      kind: "asset",
      openingBalanceCents: 0,
      reconciledBalanceCents: null,
      reconciledAt: null,
      balanceCents: 2_50_000_00,
      onBudget: false,
      archived: false,
      sortOrder: 3,
    },
  ],
}));

const query = <T,>(data: T) => ({
  data,
  isLoading: false,
  isPending: false,
  isError: false,
  error: null,
  refetch: vi.fn(),
});

vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));

vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => false }));
vi.mock("@/api/householdToday", () => ({ useHouseholdToday: () => ({ today: "2026-08-21", month: "2026-08", data: { period: { month: "2026-08", startDate: "2026-08-01", endDate: "2026-08-31", cycleEnd: "2026-08-31" } }, isError: false }) }));
vi.mock("@/api/accounts", () => ({
  useAccounts: () => query(accountData.accounts),
  useCreateAccount: () => ({ mutate: vi.fn(), isPending: false }),
  useReconcileAccount: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateAccountSettings: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateTrackingBalance: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/api/netPosition", () => ({
  useNetPosition: () => query({
    asOf: "2026-08-21", assetsCents: 12_480_00, debtsCents: 800_00, netCents: 11_680_00, accounts: [],
    months: [{ month: "2026-08", asOf: "2026-08-21", assetsCents: 12_480_00, debtsCents: 800_00, netCents: 11_680_00 }],
  }),
}));


vi.mock("@/api/transactions", () => ({
  useAccountActivity: () => query([
    { accountId: "checking", entries: 2, spentCents: 12_000 },
  ]),
}));

afterEach(cleanup);

describe("Accounts register rendered accessibility", () => {
  test("has no serious or critical axe violations with balances and activity", async () => {
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><MemoryRouter><AccountsPage /></MemoryRouter></QueryClientProvider>);
    await expectNoSeriousAxeViolations(view.container);
  });
});
