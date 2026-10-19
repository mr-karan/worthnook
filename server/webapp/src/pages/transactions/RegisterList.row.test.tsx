/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "@/lib/api";
import { setActiveCurrencyMetadata, setCurrencyRegistry } from "@/lib/money";
import type { Transaction } from "@/lib/types";
import { RegisterList } from "@/pages/transactions/RegisterList";

import { groupByDate, registerBlocks } from "./filters";

// CategoryCell needs the undo provider, which these tests do not exercise.
vi.mock("@/undo/UndoProvider", () => ({
  useUndo: () => ({ trackTxnCategory: vi.fn(), trackTxnEdit: vi.fn() }),
}));

const accountNames: Record<string, string> = {
  savings: "HDFC Savings",
  card: "Infinia",
};

const transactions: Transaction[] = [
  {
    // An app-made transfer: no payee, both legs share a transferGroupId.
    id: "cc-bill-out",
    date: "2026-09-16",
    occurredAt: null,
    payeeName: null,
    amountCents: -5_000_000,
    notes: "CC Bill",
    accountId: "savings",
    categoryId: null,
    transferGroupId: "tg-cc",
    transferAccountId: "card",
    cleared: false,
    tags: [],
  },
  {
    id: "cc-bill-in",
    date: "2026-09-16",
    occurredAt: null,
    payeeName: null,
    amountCents: 5_000_000,
    notes: "CC Bill",
    accountId: "card",
    categoryId: null,
    transferGroupId: "tg-cc",
    transferAccountId: "savings",
    cleared: false,
    tags: [],
  },
  {
    id: "salary",
    date: "2026-09-15",
    occurredAt: null,
    payeeName: "Acme Payroll",
    amountCents: 120_000_00,
    notes: null,
    accountId: "savings",
    categoryId: null,
    cleared: false,
    tags: [],
  },
  {
    id: "groceries",
    date: "2026-09-15",
    occurredAt: null,
    payeeName: "Fresh Mart",
    amountCents: -1_200_00,
    notes: null,
    accountId: "savings",
    categoryId: "food",
    cleared: false,
    tags: [],
  },
  {
    id: "unnamed",
    date: "2026-09-14",
    occurredAt: null,
    payeeName: null,
    amountCents: -500_00,
    notes: null,
    accountId: "savings",
    categoryId: null,
    cleared: false,
    tags: [],
  },
];

// jsdom has no matchMedia; `wide` answers the row's one breakpoint query.
const viewport = { wide: false };
beforeEach(() => {
  setActiveCurrencyMetadata("INR", 2);
  viewport.wide = false;
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: viewport.wide, media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function renderRegister() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RegisterList
        blocks={registerBlocks(groupByDate(transactions))}
        categoryGroups={[{ group: "Needs", categories: [{ id: "food", name: "Groceries" }] }]}
        categoryName={(id) => (id === "food" ? "Groceries" : null)}
        accountName={(id) => accountNames[id] ?? ""}
        accountCurrency={() => "INR"}
        showAccount
        entryCount={transactions.length}
                onTransactionDetails={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

/** The register renders one row form at every width, so each row's text
 *  appears once. */
describe("what a register row is called", () => {
  test("names a transfer leg for the account it moved between, not 'Unknown'", () => {
    const view = renderRegister();

    expect(view.getAllByText("Transfer to Infinia")).toHaveLength(1);
    expect(view.getAllByText("Transfer from HDFC Savings")).toHaveLength(1);
    expect(view.getAllByText("Transfer")).toHaveLength(2);
  });

  test("leaves an unnamed ordinary row reading 'Unknown'", () => {
    const view = renderRegister();
    expect(view.getAllByText("Unknown")).toHaveLength(1);
  });
});

describe("the amount marks which way the money went", () => {
  function amounts(view: ReturnType<typeof renderRegister>, flow: string): HTMLElement[] {
    return [...view.container.querySelectorAll<HTMLElement>(`[data-flow="${flow}"]`)];
  }

  test("every transaction row carries one flow-marked amount", () => {
    const view = renderRegister();
    // Day nets are not transactions and carry no flow mark.
    expect([...view.container.querySelectorAll("[data-flow]")].map((node) => node.getAttribute("data-flow")).sort())
      .toEqual(["in", "out", "out", "transfer", "transfer"]);
  });

  test("money in is green with a plus, spending is ink with a minus", () => {
    const view = renderRegister();
    const [income] = amounts(view, "in");
    expect(income?.textContent).toBe("+₹1,20,000.00");
    expect(income?.className).toContain("text-positive");

    const spending = amounts(view, "out").map((node) => node.textContent);
    expect(spending.sort()).toEqual(["\u2212₹1,200.00", "\u2212₹500.00"]);
    for (const node of amounts(view, "out")) {
      expect(node.className).toContain("text-foreground");
      expect(node.className).not.toContain("text-positive");
    }
  });

  test("a transfer is muted and carries the transfer icon, so colour is not the only signal", () => {
    const view = renderRegister();
    const legs = amounts(view, "transfer");
    expect(legs.map((node) => node.textContent).sort()).toEqual(["+₹50,000.00", "\u2212₹50,000.00"]);
    for (const leg of legs) {
      expect(leg.className).toContain("text-muted-foreground");
      expect(leg.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    }
  });

  test("the minor digits render in their own smaller span and are never dropped", () => {
    const view = renderRegister();
    const [income] = amounts(view, "in");
    const fraction = income?.querySelector(":scope > span > span");
    expect(fraction?.textContent).toBe(".00");
    expect(fraction?.className).toContain("text-muted-foreground");
  });
});

describe("the row opens its details and selection stays available", () => {
  test("the payee is one labelled button per row, with no separate edit icon", () => {
    const onTransactionDetails = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <RegisterList
          blocks={registerBlocks(groupByDate(transactions))}
          categoryGroups={[]}
          categoryName={() => null}
          accountName={(id) => accountNames[id] ?? ""}
          accountCurrency={() => "INR"}
          showAccount
          entryCount={transactions.length}
                    selection={{ isSelected: () => false, toggle: vi.fn(), setMany: vi.fn() }}
          onTransactionDetails={onTransactionDetails}
        />
      </QueryClientProvider>,
    );
    const openers = view.getAllByRole("button", { name: /^Transaction details for / });
    expect(openers).toHaveLength(transactions.length);
    fireEvent.click(view.getByRole("button", { name: "Transaction details for Fresh Mart" }));
    expect(onTransactionDetails).toHaveBeenCalledWith(expect.objectContaining({ id: "groceries" }));
    expect(view.getAllByRole("checkbox", { name: /^Select (?!all$)/ })).toHaveLength(transactions.length);
    expect(view.container.querySelector("[data-selecting]")).toBeNull();
  });

  test("any selected row puts the whole register in selection mode", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <RegisterList
          blocks={registerBlocks(groupByDate(transactions))}
          categoryGroups={[]}
          categoryName={() => null}
          accountName={(id) => accountNames[id] ?? ""}
          accountCurrency={() => "INR"}
          showAccount
          entryCount={transactions.length}
                    selection={{ isSelected: (id) => id === "salary", toggle: vi.fn(), setMany: vi.fn() }}
          onTransactionDetails={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(view.container.querySelector('[data-selecting="true"]')).toBeTruthy();
    expect(view.container.querySelectorAll('[data-selected="true"]')).toHaveLength(1);
  });

  test("an uncategorised row offers the category picker in words", () => {
    const view = renderRegister();
    // Acme Payroll and the unnamed row have no category. Transfers never do.
    expect(view.getAllByRole("button", { name: "Uncategorised" })).toHaveLength(2);
  });

  test("on a wide screen the category has its own column and renders once", () => {
    viewport.wide = true;
    const view = renderRegister();
    const pickers = view.getAllByRole("button", { name: "Uncategorised" });
    expect(pickers).toHaveLength(2);
    for (const picker of pickers) {
      expect(picker.closest("[data-slot=register-category]")).not.toBeNull();
    }
  });

  test("on a phone the category leads line 2 instead", () => {
    const view = renderRegister();
    expect(view.container.querySelector("[data-slot=register-category]")).toBeNull();
  });
});

describe("dates live in the headings", () => {
  function renderBlocks(rows: Transaction[], dayNets?: Array<{ key: string; netCents: number }>, monthNets?: Array<{ key: string; netCents: number; startDate: string; endDate: string }>) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <RegisterList
          blocks={registerBlocks(groupByDate(rows, dayNets), monthNets, dayNets)}
          categoryGroups={[]}
          categoryName={() => null}
          accountName={(id) => accountNames[id] ?? ""}
          accountCurrency={() => "INR"}
          showAccount
          entryCount={rows.length}
          onTransactionDetails={vi.fn()}
        />
      </QueryClientProvider>,
    );
  }
  const september = transactions[2];
  const unnamed = transactions[4];
  if (!september || !unnamed) throw new Error("fixture rows missing");

  test("each day has one sticky heading with the server's net, and rows carry no date", () => {
    const view = renderBlocks(transactions, [
      { key: "2026-09-16", netCents: 0 },
      { key: "2026-09-15", netCents: 118_800_00 },
      { key: "2026-09-14", netCents: -500_00 },
    ]);
    const bars = view.getAllByRole("heading", { level: 3 }).map((heading) => heading.parentElement);
    expect(bars).toHaveLength(3);
    for (const bar of bars) {
      expect(bar?.className).toContain("sticky");
      // The opaque page ground the list sits on, so scrolled rows never show through.
      expect(bar?.className).toMatch(/\bbg-background\b/);
    }
    expect(bars[1]?.textContent).toContain("+₹1,18,800.00");
    expect(bars[1]?.lastElementChild?.className).toContain("text-positive");
    expect(bars[2]?.textContent).toContain("-₹500.00");
    expect(bars[2]?.lastElementChild?.className).not.toContain("text-positive");
    expect(view.container.querySelector("[role=listitem] time")).toBeNull();
    expect(view.container.querySelector("[data-period]")).toBeNull();
  });

  test("rows across months get a month row with the month's net from server figures", () => {
    const view = renderBlocks([september, { ...unnamed, date: "2026-08-30" }], [
      { key: "2026-09-15", netCents: 17_289_00 },
      { key: "2026-08-30", netCents: -500_00 },
    ], [{ key: "2026-09", netCents: 17_289_00, startDate: "2026-09-01", endDate: "2026-09-30" }, { key: "2026-08", netCents: -500_00, startDate: "2026-08-01", endDate: "2026-08-31" }]);
    expect([...view.container.querySelectorAll("[data-period=month]")].map((month) => month.textContent))
      .toEqual(["September 2026·net+₹17,289.00", "August 2026·net-₹500.00"]);
    view.getByRole("heading", { level: 3, name: "September 2026" });
    expect(view.getAllByRole("heading", { level: 4 })).toHaveLength(2);
  });

  test("without server figures a month row shows only its label", () => {
    const view = renderBlocks([september, { ...unnamed, date: "2026-08-30" }]);
    expect([...view.container.querySelectorAll("[data-period=month]")].map((month) => month.textContent))
      .toEqual([]);
  });

  test("rows across years get a year row above the first month of each year", () => {
    const view = renderBlocks([september, { ...unnamed, date: "2025-12-30" }], [
      { key: september.date, netCents: 0 },
      { key: "2025-12-30", netCents: 0 },
    ], [{ key: "2026-09", netCents: 0, startDate: "2026-09-01", endDate: "2026-09-30" }, { key: "2025-12", netCents: 0, startDate: "2025-12-01", endDate: "2025-12-31" }]);
    expect([...view.container.querySelectorAll("[data-period]")].map((node) => node.textContent))
      .toEqual(["2026·net₹0.00", "September 2026·net₹0.00", "2025·net₹0.00", "December 2025·net₹0.00"]);
    expect(view.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["2026", "2025"]);
    expect(view.getAllByRole("heading", { level: 5 })).toHaveLength(2);
  });
});

describe("the phone row uses the signed amount, the row state and clickable tags", () => {
  function renderRows(rows: Transaction[], extra: { onTagFilter?: (tag: { id: string; name: string }) => void } = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <RegisterList
          blocks={registerBlocks(groupByDate(rows))}
          categoryGroups={[]}
          categoryName={() => null}
          accountName={(id) => accountNames[id] ?? ""}
          accountCurrency={(id) => (id === "tokyo" ? "JPY" : "INR")}
          showAccount
          entryCount={rows.length}
          onTransactionDetails={vi.fn()}
          onTagFilter={extra.onTagFilter}
        />
      </QueryClientProvider>,
    );
  }
  const groceries = transactions[3];
  if (!groceries) throw new Error("fixture rows missing");

  test("a yen account shows its amount with no minor digits", () => {
    setCurrencyRegistry([{ code: "INR", minorDigits: 2 }, { code: "JPY", minorDigits: 0 }]);
    const view = renderRows([{ ...groceries, id: "ramen", accountId: "tokyo", amountCents: -3500 }]);
    expect(view.container.querySelector('[data-flow="out"]')?.textContent).toBe("\u2212¥3,500");
  });

  test("a Pending clock marks an uncleared row cleared; a reconciled row shows a lock; a cleared row shows nothing", async () => {
    const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: { ...groceries, cleared: true } });
    const view = renderRows([
      groceries,
      { ...groceries, id: "done", payeeName: "Posted", cleared: true },
      { ...groceries, id: "locked", payeeName: "Locked", cleared: true, reconciled: true },
    ]);
    const pending = view.getByRole("button", { name: "Pending. Mark cleared" });
    expect(pending.querySelector("svg")).not.toBeNull();
    expect(view.container.querySelectorAll('[data-row-state="reconciled"]')).toHaveLength(1);
    fireEvent.click(pending);
    await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/groceries", { cleared: true }));
  });

  test("a tag chip filters by its tag", () => {
    const onTagFilter = vi.fn();
    const view = renderRows([{ ...groceries, tags: [{ id: "tag-trip", name: "Goa trip", color: null }] }], { onTagFilter });
    fireEvent.click(view.getByRole("button", { name: "Show transactions tagged Goa trip" }));
    expect(onTagFilter).toHaveBeenCalledWith(expect.objectContaining({ id: "tag-trip" }));
  });
});
