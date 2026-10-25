/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "@/lib/api";
import { setActiveCurrencyMetadata } from "@/lib/money";
import type { UpcomingOccurrence } from "@/api/reports_recurring";
import type { RegisterTotals } from "@/api/transactions";
import { TransactionsPage } from "@/pages/TransactionsPage";
import { TransactionDetailDialog } from "@/pages/transactions/TransactionDetailDialog";
import type { Transaction } from "@/lib/types";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";

const rulesMock = vi.hoisted(() => ({ recategorise: vi.fn() }));
vi.mock("@/api/rules", () => ({
  useRecategorise: () => ({ isPending: false, mutate: rulesMock.recategorise }),
}));

const data = vi.hoisted(() => ({
  accounts: [
    { id: "savings", name: "HDFC Savings", kind: "savings", openingBalanceCents: 0, reconciledBalanceCents: null, reconciledAt: null, balanceCents: 0, onBudget: true, archived: false, sortOrder: 1 },
    { id: "card", name: "Travel Card", kind: "credit_card", openingBalanceCents: 0, reconciledBalanceCents: null, reconciledAt: null, balanceCents: 0, onBudget: true, archived: false, sortOrder: 2 },
    { id: "loan", name: "SBI Home Loan", kind: "liability", currencyCode: "INR", openingBalanceCents: 0, reconciledBalanceCents: null, reconciledAt: null, balanceCents: -50_00_000_00, onBudget: false, archived: false, sortOrder: 3 },
    { id: "flat", name: "Flat", kind: "asset", currencyCode: "INR", openingBalanceCents: 0, reconciledBalanceCents: null, reconciledAt: null, balanceCents: 80_00_000_00, onBudget: false, archived: false, sortOrder: 4 },
  ],
  categories: [{ id: "travel", name: "Travel", groupId: "wants" }],
  groups: [{ id: "wants", name: "Wants" }],
  transactions: [
    {
      id: "stmt-goibibo", date: "2026-06-12", occurredAt: null, payeeName: "Goibibo Hotels Pvt",
      amountCents: -4_215_00, notes: null, accountId: "card", categoryId: "travel",
      origin: "statement" as const, originRef: "FITID-99", cleared: true, reconciled: true, tags: [],
    },
    {
      id: "sms-goibibo", date: "2026-06-11", occurredAt: null, payeeName: "GOIBIBO*QLSSHHND",
      amountCents: -4_215_00, notes: null, accountId: "savings", categoryId: null,
      origin: "sms" as const, originRef: "sms-8842", cleared: false, reconciled: false, tags: [],
    },
    {
      id: "grocery", date: "2026-06-10", occurredAt: null, payeeName: "Fresh Mart",
      amountCents: -120_00, notes: null, accountId: "savings", categoryId: "travel",
      origin: "manual" as const, originRef: null, cleared: false, reconciled: false, tags: [],
    },
  ],
}));

const query = <T,>(value: T) => ({
  data: value,
  isLoading: false,
  isPending: false,
  isError: false,
  error: null,
  refetch: vi.fn(),
});

const evidenceSource = vi.hoisted(() => ({
  pageFailed: false,
  fetchNextPage: vi.fn(),
  rows: undefined as Transaction[] | undefined,
  metric: undefined as unknown,
  tagIds: undefined as unknown,
  search: undefined as unknown,
  totals: {
    inflowCents: 0, outflowCents: -433_500, netCents: -433_500,
    metricCents: null, entryCount: 3, uncategorizedCount: 1,
    groupNets: [
      { key: "2026-06-12", netCents: -421_500 },
      { key: "2026-06-11", netCents: 0 },
      { key: "2026-06-10", netCents: -12_000 },
    ],
  } as RegisterTotals,
  totalsFor: undefined as ((filters: string) => RegisterTotals) | undefined,
}));
const aiState = vi.hoisted(() => ({ enabled: false, eligible: [] as Transaction[] }));
const scheduled = vi.hoisted(() => ({ occurrences: [] as UpcomingOccurrence[] }));

vi.mock("@/hooks/useSession", () => ({
  useSignedIn: () => true,
}));
vi.mock("@/api/householdToday", () => ({ useHouseholdToday: () => ({ today: "2026-06-15", month: "2026-06", data: { period: { month: "2026-06", startDate: "2026-06-01", endDate: "2026-06-15", cycleEnd: "2026-06-15" } }, isError: false }) }));
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => false }));
vi.mock("@/api/accounts", () => ({ useAccounts: () => query(data.accounts), useReconcileAccount: () => ({ mutate: vi.fn(), isPending: false }), useUpdateTrackingBalance: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/api/users", () => ({
  useUsers: () => ({ data: [{ id: "p1", name: "Person 1", username: "person1" }], aiEnabled: aiState.enabled }),
}));
vi.mock("@/api/categories", () => ({
  useCategories: () => query(data.categories),
  useCategoryGroups: () => query(data.groups),
}));
vi.mock("@/api/tags", () => ({
  useTags: () => query([]),
  useCreateTag: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/api/reports_recurring", () => ({
  useRecurringReport: () => query({ asOf: "2026-06-15", upcoming: scheduled.occurrences, monthly: [], flags: [] }),
}));
vi.mock("@/api/transactions", async (importOriginal) => {
  const { useState } = await import("react");
  return {
    ...await importOriginal<typeof import("@/api/transactions")>(),
    // Pages of 200 like the server, kept per query like React Query's cache.
    useTransactionPages: (...args: unknown[]) => {
      evidenceSource.metric = args[5];
      evidenceSource.tagIds = args[4];
      evidenceSource.search = args[2];
      const key = JSON.stringify(args);
      const [loaded, setLoaded] = useState<Record<string, number>>({});
      const pages = loaded[key] ?? 1;
      const totals = evidenceSource.totalsFor?.(args[6] as string) ?? evidenceSource.totals;
      const rows = (evidenceSource.rows ?? data.transactions).slice(0, pages * 200);
      const hasNextPage = evidenceSource.pageFailed || rows.length < (evidenceSource.rows ?? data.transactions).length;
      return { ...query(undefined), transactions: rows, totals, hasNextPage,
        isError: evidenceSource.pageFailed, isFetchNextPageError: evidenceSource.pageFailed,
        isFetchingNextPage: false, fetchNextPage: () => { evidenceSource.fetchNextPage(); setLoaded({ ...loaded, [key]: pages + 1 }); } };
    },
    useUncategorisedTransactions: () => query(aiState.eligible),
    useGroupTransactions: () => ({ mutate: vi.fn(), isPending: false }),
    useUngroup: () => ({ mutate: vi.fn(), isPending: false }),
    useBulkSetCategory: () => ({ mutate: vi.fn(), isPending: false }),
    useDeleteTransaction: () => ({ mutate: vi.fn(), isPending: false }),
    useSetTransactionTags: () => ({ mutate: vi.fn(), isPending: false }),
    useUpdateTransaction: () => ({ mutate: vi.fn(), isPending: false }),
  };
});
vi.mock("@/api/captures", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/captures")>()),
  useUnreadCaptures: () => ({ data: { captures: [], nextCursor: null }, isLoading: false }),
}));
vi.mock("@/undo/UndoProvider", () => ({ useUndo: () => ({ trackTxnEdit: vi.fn() }) }));

beforeEach(() => {
  setActiveCurrencyMetadata("INR", 2);
  vi.spyOn(api, "get").mockImplementation(async (path) => {
    if (path.includes("/transactions/search")) {
      const metric = new URL(path, "https://worthnook.invalid").searchParams.get("metric");
      return { totals: { ...evidenceSource.totals, metricCents: metric === "spending" ? 433500 : 0 } };
    }
    return { captures: [], nextCursor: null };
  });
  rulesMock.recategorise.mockClear();
  evidenceSource.rows = undefined;
  evidenceSource.pageFailed = false;
  evidenceSource.fetchNextPage.mockClear();
  evidenceSource.metric = undefined;
  evidenceSource.totals = {
    inflowCents: 0, outflowCents: -433_500, netCents: -433_500,
    metricCents: null, entryCount: 3, uncategorizedCount: 1,
    groupNets: [
      { key: "2026-06-12", netCents: -421_500 },
      { key: "2026-06-11", netCents: 0 },
      { key: "2026-06-10", netCents: -12_000 },
    ],
  };
  evidenceSource.totalsFor = undefined;
  aiState.enabled = false;
  aiState.eligible = [];
  scheduled.occurrences = [];
});
afterEach(() => { vi.restoreAllMocks(); cleanup(); });

function renderRegister(entry = "/transactions") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <TransactionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function stat(view: ReturnType<typeof renderRegister>, label: string): string | null {
  const totals = view.container.querySelector('[aria-label="Register totals"]');
  const cell = [...(totals?.children ?? [])].find(
    (node) => node.firstElementChild?.textContent === label,
  );
  return cell?.lastElementChild?.textContent ?? null;
}

describe("Overview economic evidence", () => {
  test("passes the metric to the complete source and counts spending against refunds", () => {
    evidenceSource.rows = [
      { ...data.transactions[2]!, id: "allocation", amountCents: -4000 },
      { ...data.transactions[2]!, id: "refund", amountCents: 2000 },
    ];
    evidenceSource.totals = { ...evidenceSource.totals,
      inflowCents: 2000, outflowCents: -4000, netCents: -2000,
      metricCents: 2000, entryCount: 2 };
    const view = renderRegister("/transactions?range=custom&start=2026-06-01&end=2026-06-30&metric=spending");
    expect(evidenceSource.metric).toBe("spending");
    expect(view.getByRole("alert", { name: "Overview evidence" }).textContent).toContain("₹20.00");
    expect(stat(view, "Money out")).toBeNull();
    expect(stat(view, "Money in")).toBeNull();
  });

  test("shows the server's whole-range figure before later pages load", () => {
    evidenceSource.rows = Array.from({ length: 300 }, (_, index) => ({ ...data.transactions[2]!, id: `spend-${index}`, amountCents: -1000 }));
    evidenceSource.totals = { ...evidenceSource.totals, outflowCents: -300_000, netCents: -300_000, metricCents: 300_000, entryCount: 300 };
    const view = renderRegister("/transactions?metric=spending");
    expect(view.getByRole("alert", { name: "Overview evidence" }).textContent).toContain("₹3,000.00");
    expect(view.getByText("Showing 200 of 300 entries")).toBeTruthy();
  });

  test("Other categories excludes the shown categories and has a visible reset", () => {
    evidenceSource.rows = [{ ...data.transactions[2]!, amountCents: -4000 }];
    evidenceSource.totalsFor = (filters) => ({
      ...evidenceSource.totals,
      metricCents: new URLSearchParams(filters).has("excludeCategoryId") ? 0 : 4000,
    });
    const view = renderRegister("/transactions?metric=spending&excludeCategory=travel");
    expect(view.getByRole("alert", { name: "Overview evidence" }).textContent).toContain("₹0.00");
    fireEvent.click(view.getByRole("button", { name: "Include all categories" }));
    expect(view.getByRole("alert", { name: "Overview evidence" }).textContent).toContain("₹40.00");
  });
});
describe("server account balance beside register totals", () => {
  test("scoped balance is the server's Cleared + Uncleared = Working, not period movement", () => {
    const card = data.accounts[1]!;
    const original = { ...card };
    Object.assign(card, { balanceCents: 12_500, clearedBalanceCents: 10_000, unclearedBalanceCents: 2_500 });
    try {
      const view = renderRegister("/transactions?accounts=card");
      const equation = view.getByRole("group", { name: `${card.name} balance` });
      expect(equation.textContent).toMatch(/Cleared₹100\.00.*\+.*Uncleared₹25\.00.*=.*Working balance₹125\.00$/);
      expect(view.container.querySelector('[aria-label="Register totals"]')?.textContent).toContain("Net -₹4,335.00");
    } finally {
      Object.assign(card, original);
    }
  });

  test("an unknown scoped account never presents a fabricated zero balance", () => {
    const view = renderRegister("/transactions?accounts=missing");
    expect(view.queryByRole("group", { name: /balance$/ })).toBeNull();
  });
});


describe("empty register on a tracking account", () => {
  beforeEach(() => {
    evidenceSource.rows = [];
    evidenceSource.totals = { ...evidenceSource.totals, entryCount: 0, groupNets: [] };
  });

  test("one tracking account says it holds a balance and offers Update balance", () => {
    const view = renderRegister("/transactions?accounts=loan&range=year");
    view.getByText("A tracking account holds one balance. It has no transactions.");
    expect(view.queryByText("No transactions match the filters.")).toBeNull();
    const register = view.getByRole("region", { name: "Activity register" });
    fireEvent.click(within(register).getByRole("button", { name: "Update balance" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("several tracking accounts point to Accounts", () => {
    const view = renderRegister("/transactions?accounts=loan,flat");
    view.getByText("Tracking accounts hold one balance. They have no transactions.");
    within(view.getByRole("region", { name: "Activity register" })).getByRole("button", { name: "Open Accounts" });
  });

  test("a budget account in the selection keeps the filter message", () => {
    const view = renderRegister("/transactions?accounts=loan,savings");
    view.getByText("No transactions match the filters.");
    expect(view.queryByText(/hold(s)? one balance/)).toBeNull();
  });
});

describe("register layout and keyboard affordances", () => {
  test("renders one row form at every width, so each row's controls appear once", () => {
    evidenceSource.rows = [{ ...data.transactions[2]!, notes: "Shopping list" }] as Transaction[];
    const view = renderRegister();
    const region = view.container.querySelector(".\\@container\\/register")!;
    expect(region).toBeTruthy();
    expect(region.querySelector("table")).toBeNull();
    expect(region.textContent).toContain("-₹120.00");
    expect(view.getAllByRole("button", { name: "Transaction details for Fresh Mart" })).toHaveLength(1);
    expect(view.getAllByRole("checkbox", { name: "Select Fresh Mart" })).toHaveLength(1);
    expect(region.querySelector('[aria-label="Transaction annotations"]')).toBeTruthy();
  });

  test("an old group link still opens the register under day headings, and selection marks its row", () => {
    const requested: string[] = [];
    evidenceSource.totalsFor = (filters) => {
      requested.push(filters);
      return evidenceSource.totals;
    };
    const view = renderRegister("/transactions?group=none");
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.some((filters) => new URLSearchParams(filters).has("filterGrouping"))).toBe(false);
    view.getByRole("heading", { name: /\b10\b.*Jun|Jun.*\b10\b/ });
    const freshMart = view.getByRole("button", { name: "Transaction details for Fresh Mart" }).closest("[role=listitem]")!;
    expect(freshMart.querySelector("time[datetime]")).toBeNull();
    fireEvent.click(view.getAllByRole("checkbox", { name: "Select Fresh Mart" })[0]!);
    expect(view.container.querySelector('[data-selected="true"]')).toBeTruthy();
    expect(view.getByText("1 selected")).toBeTruthy();
  });
});

describe("a tag chip in a row filters Activity", () => {
  test("a click narrows the register to that one tag", () => {
    evidenceSource.rows = data.transactions.map((row) => row.id === "grocery"
      ? { ...row, tags: [{ id: "tag-trip", name: "Goa trip", color: null }] } : row);
    const view = renderRegister();
    expect(evidenceSource.tagIds).toEqual([]);
    fireEvent.click(view.getByRole("button", { name: "Show transactions tagged Goa trip" }));
    expect(evidenceSource.tagIds).toEqual(["tag-trip"]);
  });
});

describe("register rows", () => {
  test("renders every row the server sends", () => {
    const view = renderRegister();
    expect(view.getAllByText("GOIBIBO*QLSSHHND").length).toBeGreaterThan(0);
    expect(view.getAllByText("Goibibo Hotels Pvt").length).toBeGreaterThan(0);
  });

  test("shows the server's money totals and no duplicate caption", async () => {
    const view = renderRegister();
    // The figure is the server's; the client never adds rows.
    await waitFor(() => expect(stat(view, "Spending")).toContain("4,335.00"));
    expect(view.container.textContent).not.toContain("8,550.00");
    expect(stat(view, "Transactions")).toContain("3");
    expect(stat(view, "Not counted")).toBeNull();
  });

  test("keeps reconciliation distinct from cleared and shows only the actionable states", () => {
    const view = renderRegister();
    expect(view.getAllByText("Reconciled").length).toBeGreaterThan(0);
    expect(view.queryAllByText("Uncleared")).toHaveLength(0);
    expect(view.queryAllByText("Cleared")).toHaveLength(0);
  });

  test("every row still states its source, without printing it beside each payee", () => {
    const view = renderRegister();
    for (const label of ["Statement", "Bank message", "Manual"]) {
      expect(view.queryAllByText(label), label).toHaveLength(0);
    }
    const summaries = [...view.container.querySelectorAll(".sr-only")].map((node) => node.textContent);
    expect(summaries).toContain("Source: Statement. Confirmed against a bank balance, so its financial fields are locked.");
    expect(summaries).toContain("Source: Bank message. The bank has not posted this payment yet. It is not in the cleared balance.");
    expect(summaries).toContain("Source: Manual. Not cleared yet. It is not in the cleared balance until a bank message or statement line matches it.");
  });

  test("has no serious or critical axe violations with provenance badges present", async () => {
    const view = renderRegister();
    await expectNoSeriousAxeViolations(view.container);
  });
});

describe("search states the window it searched", () => {
  test("shows the active range beside the match count and offers all history", async () => {
    evidenceSource.rows = [data.transactions[0], data.transactions[1]] as Transaction[];
    const view = renderRegister("/transactions?q=goibibo");
    const scope = view.getByRole("status", { name: "Search scope" });
    expect(scope.textContent).toContain("Searching…");
    await waitFor(() => expect(scope.textContent).toContain("3 matches"));
    expect(scope.textContent).toContain("This month");
    expect(scope.textContent).toMatch(/\d{4}-\d{2}-\d{2} → \d{4}-\d{2}-\d{2}/);
    view.getByRole("button", { name: "Search all history" });
  });

  test("widening to all history keeps the search text", () => {
    evidenceSource.rows = [data.transactions[0], data.transactions[1]] as Transaction[];
    const view = renderRegister("/transactions?q=goibibo");
    fireEvent.click(view.getByRole("button", { name: "Search all history" }));

    const search = view.container.querySelector<HTMLInputElement>('input[type="search"]')!;
    expect(search.value).toBe("goibibo");
    const scope = view.getByRole("status", { name: "Search scope" });
    expect(scope.textContent).toContain("All time");
    expect(scope.textContent).toContain("every transaction");
    expect(view.queryByRole("button", { name: "Search all history" })).toBeNull();
  });

  test("keeps the scope visible when a search finds nothing in the window", async () => {
    evidenceSource.rows = [];
    evidenceSource.totals = { ...evidenceSource.totals, entryCount: 0 };
    const view = renderRegister("/transactions?q=langkawi");
    const scope = view.getByRole("status", { name: "Search scope" });
    expect(scope.textContent).toContain("Searching…");
    await waitFor(() => expect(scope.textContent).toContain("0 matches"));
    view.getByRole("button", { name: "Search all history" });
  });
});

describe("correct-and-relearn in the detail dialog", () => {
  const groceryTxn = data.transactions[2] as unknown as Transaction;
  const reconciledTxn = data.transactions[0] as unknown as Transaction;

  function renderDialog(txn: Transaction = groceryTxn) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TransactionDetailDialog
            transaction={txn}
            accounts={data.accounts as never}
            categories={data.categories as never}
            tags={[]}
            open
            onOpenChange={() => {}}
            onDeleted={() => {}}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  test("offers relearn on an editable row and fires recategorise with the chosen category", () => {
    const view = renderDialog();
    expect(view.baseElement.textContent).toContain("Fresh Mart");
    expect(view.baseElement.textContent).not.toContain("Categorised as");

    fireEvent.click(view.getByRole("button", { name: /Always use/ }));
    expect(rulesMock.recategorise).toHaveBeenCalledTimes(1);
    expect(rulesMock.recategorise.mock.calls[0][0]).toMatchObject({
      id: groceryTxn.id, categoryId: "travel", relearn: true,
    });
  });

  test("offers nothing on a reconciled row, whose category is frozen", () => {
    const view = renderDialog(reconciledTxn);
    expect(view.queryByRole("button", { name: /Always use/ })).toBeNull();
  });
});

describe("scheduled money does not push the register below the fold", () => {
  beforeEach(() => {
    scheduled.occurrences = Array.from({ length: 5 }, (_, i) => ({
      recurrenceId: `rec-${i}`, date: `2026-06-2${i}`, payeeName: `Scheduled ${i}`, amountCents: -1_000_00,
      accountId: "savings", accountName: "Savings", categoryId: "travel", notes: null,
      cadence: "monthly", interval: 1,
    }));
  });

  test("collapses projections by default while stating their count and status", async () => {
    const view = renderRegister();
    const toggles = view.getAllByRole("button", { expanded: false, name: /Upcoming \(5\)/ });
    expect(toggles.length).toBeGreaterThan(0);
    expect(toggles[0]!.textContent).toContain("projected · not posted");
    expect(view.queryAllByText("Scheduled 0")).toHaveLength(0);
    expect(view.getAllByText("Fresh Mart").length).toBeGreaterThan(0);
    expect(stat(view, "Transactions")).toContain("3");
    await waitFor(() => expect(stat(view, "Spending")).toContain("4,335.00"));
  });

  test("expansion is preserved and reversible", () => {
    const view = renderRegister();
    fireEvent.click(view.getAllByRole("button", { name: /Upcoming \(5\)/ })[0]!);
    expect(view.getAllByText("Scheduled 0").length).toBeGreaterThan(0);
    expect(view.getAllByRole("button", { expanded: true, name: /Upcoming \(5\)/ }).length).toBeGreaterThan(0);
    fireEvent.click(view.getAllByRole("button", { name: /Upcoming \(5\)/ })[0]!);
    expect(view.queryAllByText("Scheduled 0")).toHaveLength(0);
  });
});

describe("closing the detail dialog returns the keyboard to the row", () => {
  test("focus goes back to the control that opened it", async () => {
    const view = renderRegister();
    const opener = view.getAllByRole("button", { name: /^Transaction details for / })[0]!;
    opener.focus();
    fireEvent.click(opener);

    const dialog = screen.getByRole("dialog");
    expect(dialog).not.toBeNull();

    // The overlay restores focus after closing, so flush the click first.
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});


// 400 real row controls can exceed the default timeout in the full suite.
test("large history mounts 200 rows, loads more, and keeps full server totals", { timeout: 30_000 }, async () => {
  evidenceSource.rows = Array.from({ length: 1000 }, (_, index) => ({
    ...data.transactions[2], id: `history-${index}`, payeeName: `History ${index}`,
  }));
  evidenceSource.totals = { ...evidenceSource.totals, entryCount: 1000 };
  const view = renderRegister("/transactions?range=all");
  expect(view.getAllByRole("listitem", { hidden: true })).toHaveLength(200);
  expect(stat(view, "Transactions")).toContain("1000");
  fireEvent.click(view.getByLabelText("Select all"));
  expect(view.getByText("200 selected")).toBeTruthy();
  fireEvent.click(view.getByText("Load more"));
  expect(view.getAllByRole("listitem", { hidden: true })).toHaveLength(400);
  fireEvent.change(view.getByLabelText("Search transactions"), { target: { value: "History" } });
  await waitFor(() => expect(evidenceSource.search).toBe("History"));
  expect(view.getAllByRole("listitem", { hidden: true })).toHaveLength(200);
  // Until the cleared search settles, the rows and Load more still belong to the searched query.
  fireEvent.change(view.getByLabelText("Search transactions"), { target: { value: "" } });
  fireEvent.click(view.getByText("Load more"));
  expect(evidenceSource.fetchNextPage).toHaveBeenCalledTimes(2);
  // Back on the first query its two cached pages stay loaded, but the window shows 200 again.
  await waitFor(() => expect(evidenceSource.search).toBe(""));
  expect(view.getAllByRole("listitem", { hidden: true })).toHaveLength(200);
  const fetches = evidenceSource.fetchNextPage.mock.calls.length;
  fireEvent.click(view.getByText("Load more"));
  expect(view.getAllByRole("listitem", { hidden: true })).toHaveLength(400);
  expect(evidenceSource.fetchNextPage.mock.calls.length).toBe(fetches);
});

test("a failed later page keeps loaded rows and retries that page", () => {
  evidenceSource.pageFailed = true;
  const view = renderRegister();
  const alert = view.getByText("Some transactions did not load.").closest('[role="alert"]');
  if (!(alert instanceof HTMLElement)) throw new Error("Missing page failure alert");
  expect(view.queryByText("Loading more transactions…")).toBeNull();
  expect(view.getAllByRole("listitem", { hidden: true })).toHaveLength(3);
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(evidenceSource.fetchNextPage).toHaveBeenCalledOnce();
});
