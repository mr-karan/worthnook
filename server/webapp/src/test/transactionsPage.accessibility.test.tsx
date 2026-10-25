/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";

import { TransactionsPage } from "@/pages/TransactionsPage";
import { expectNoSeriousAxeViolations } from "./accessibility";

const registerData = vi.hoisted(() => ({
  accounts: [
    { id: "checking", name: "Everyday checking", kind: "checking", openingBalanceCents: 0, reconciledBalanceCents: 12_480_00, reconciledAt: null, balanceCents: 12_480_00, onBudget: true, archived: false, sortOrder: 1 },
    { id: "card", name: "Synthetic Card", kind: "credit_card", openingBalanceCents: 0, reconciledBalanceCents: -800_00, reconciledAt: null, balanceCents: -800_00, onBudget: true, archived: false, sortOrder: 2 },
  ],
  categories: [
    { id: "groceries", name: "Groceries", groupId: "needs" },
    { id: "travel", name: "Travel", groupId: "wants" },
  ],
  groups: [
    { id: "needs", name: "Needs" },
    { id: "wants", name: "Wants" },
  ],
  tags: [
    { id: "expensed", name: "To be expensed", color: null },
    { id: "claimed", name: "Claimed", color: null },
  ],
  transactions: [
    {
      id: "grocery", date: "2026-08-22", occurredAt: null, payeeName: "Fresh Mart",
      amountCents: -12_000, notes: "Weekly shop", accountId: "checking", categoryId: "groceries",
      cleared: false, tags: [{ id: "expensed", name: "To be expensed", color: null }],
    },
    {
      id: "flight", date: "2026-08-21", occurredAt: null, payeeName: "Skyways",
      amountCents: -48_000, notes: "Work trip", accountId: "card", categoryId: "travel",
      cleared: true, tags: [{ id: "claimed", name: "Claimed", color: null }],
    },
    {
      id: "refund", date: "2026-08-21", occurredAt: null, payeeName: "Fresh Mart",
      amountCents: 2_000, notes: null, accountId: "checking", categoryId: "groceries",
      reconciled: true, cleared: true, tags: [],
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
vi.mock("@/api/householdToday", () => ({ useHouseholdToday: () => ({ today: "2026-08-22", month: "2026-08", data: { period: { month: "2026-08", startDate: "2026-08-01", endDate: "2026-08-22", cycleEnd: "2026-08-22" } }, isError: false }) }));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => false }));
vi.mock("@/api/accounts", () => ({ useAccounts: () => query(registerData.accounts) }));
vi.mock("@/api/categories", () => ({
  useCategories: () => query(registerData.categories),
  useCategoryGroups: () => query(registerData.groups),
}));
vi.mock("@/api/tags", () => ({
  useTags: () => query(registerData.tags),
  useCreateTag: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/api/reports_recurring", () => ({
  useRecurringReport: () => query({ asOf: "2026-06-15", upcoming: [], monthly: [], flags: [] }),
}));
vi.mock("@/api/transactions", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/api/transactions")>(),
  useTransactionPages: () => ({
    ...query(undefined),
    transactions: registerData.transactions,
    totals: {
      inflowCents: 2_000, outflowCents: -60_000, netCents: -58_000,
      metricCents: null, entryCount: 3, uncategorizedCount: 0,
      groupNets: [
        { key: "2026-08-22", netCents: -12_000 },
        { key: "2026-08-21", netCents: -46_000 },
      ],
    },
    hasNextPage: false,
  }),
  useUncategorisedTransactions: () => query([]),
  useGroupTransactions: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useUngroup: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useBulkSetCategory: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useDeleteTransaction: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useSetTransactionTags: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useUpdateTransaction: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock("@/api/captures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/captures")>()),
  useUnreadCaptures: () => ({ data: { captures: [], nextCursor: null }, isLoading: false }),
}));
vi.mock("@/undo/UndoProvider", () => ({ useUndo: () => ({ trackTxnEdit: vi.fn() }) }));

afterEach(cleanup);

function renderRegister(entry = "/transactions?tag=expensed") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <TransactionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Transactions register rendered accessibility", () => {
  test("has no serious or critical axe violations with tag filters, chips, and mixed statuses", async () => {
    const view = renderRegister();
    await expectNoSeriousAxeViolations(view.container);
  });

  test("reaches every structured criterion through the one Filter picker", async () => {
    const view = renderRegister();
    const trigger = view.getByRole("button", { name: /^Filter\b/ });
    expect(trigger.textContent).toContain("1");
    fireEvent.click(trigger);
    const picker = within(view.getByRole("group", { name: "Filters" }));
    for (const name of [/^Account:/, /^Category:/, /^Payee:/, /^Tag:/, /^Status:/, /^Type:/, /^Money flow:/]) {
      picker.getByRole("button", { name });
    }
    picker.getByRole("button", { name: "Tag: To be expensed" });
    await expectNoSeriousAxeViolations(view.container);
    fireEvent.click(picker.getByRole("button", { name: /^Category:/ }));
    view.getByRole("group", { name: "Category choices" });
    view.getByRole("checkbox", { name: /Groceries/ });
    await expectNoSeriousAxeViolations(view.container);
  });

  test("shows no uncategorised shortcut when everything is categorised", () => {
    const view = renderRegister();
    expect(view.queryByRole("button", { name: /uncategorised/i })).toBeNull();
  });

  test("shows notes and tags in the register row", () => {
    const view = renderRegister();

    expect(view.getAllByText("Weekly shop").length).toBeGreaterThan(0);
    expect(view.getAllByRole("group", { name: "Tags: To be expensed" }).length)
      .toBeGreaterThan(0);
  });
});
