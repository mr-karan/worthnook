/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { toast } from "@/components/ui/toast";
import type { Transaction } from "@/lib/types";
import { authStatus, bootstrap, type Call, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { SessionSync } from "@/hooks/useSession";
import { BULK_UPDATE_MAX } from "@/api/transactions";
import { TransactionsPage } from "./TransactionsPage";

const row = (overrides: Partial<Transaction>): Transaction => ({
  id: "t-1", accountId: "a-hdfc", categoryId: null, payeeName: "Swiggy", amountCents: -340_00, date: "2026-12-05", occurredAt: null,
  notes: null, cleared: true, origin: "manual", transferAccountId: null, transferGroupId: null, recurrenceId: null, tags: [],
  createdAt: 1, updatedAt: 1, ...overrides,
});

const rows = [
  row({}),
  row({ id: "t-2", payeeName: "Salary", amountCents: 90_000_00, date: "2026-12-01", categoryId: null }),
];

const totals = {
  incomeCents: 90_000_00, spendingCents: 340_00, refundsCents: 0, incomeAfterSpendingCents: 89_660_00,
  inflowCents: 90_000_00, outflowCents: -340_00, netCents: 89_660_00, metricCents: null, entryCount: 2, uncategorizedCount: 1,
  groupNets: [{ key: "2026-12-05", netCents: -340_00, startDate: "2026-12-05", endDate: "2026-12-05" }],
  monthNets: [{ key: "2026-12", netCents: 89_660_00, startDate: "2026-12-01", endDate: "2026-12-31" }],
};

beforeEach(() => stubMatchMedia((query) => query === "(min-width: 40rem)"));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function serve(extra: Record<string, unknown> = {}) {
  return mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "GET /api/v1/payees": { payees: [] },
    "GET /api/v1/transactions/search": { transactions: rows, nextCursor: null, totals },
    ...extra,
  });
}

test("the register lists this month's rows under the server's summary strip", async () => {
  const calls = serve();
  renderPage("/transactions", <TransactionsPage />);

  expect(await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ })).toBeTruthy();
  const strip = screen.getByRole("region", { name: "Register totals" });
  await waitFor(() => expect(within(strip).getByText("₹90,000")).toBeTruthy());
  expect(within(strip).getByText("₹340")).toBeTruthy();
  expect(within(strip).getByText("1 needs a category")).toBeTruthy();
  const listing = calls.find((call) => call.path.startsWith("/api/v1/transactions/search") && call.path.includes("totals=register") && !call.path.includes("metric"));
  expect(listing?.path).toContain("startDate=2026-12-01");
  expect(listing?.path).toContain("endDate=2026-12-31");
  expect(calls.filter((call) => call.path.startsWith("/api/v1/transactions/search"))).toHaveLength(1);
});

test("picking a category from the row saves it on the transaction", async () => {
  const calls = serve({ "PATCH /api/v1/transactions/t-1": { transaction: row({ categoryId: "c-food" }) } });
  renderPage("/transactions", <TransactionsPage />);

  const say = vi.spyOn(toast, "add");
  await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ });
  fireEvent.click(screen.getByRole("button", { name: "Uncategorised, category for Swiggy, 5 December 2026, −₹340" }));
  fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));

  await waitFor(() => expect(calls.find((call) => call.method === "PATCH")).toEqual({
    method: "PATCH", path: "/api/v1/transactions/t-1", body: { categoryId: "c-food" },
  }));
  // Long enough to reach Undo with the keyboard.
  await waitFor(() => expect(say).toHaveBeenCalledWith(expect.objectContaining({ title: "Category updated", timeout: 10_000 })));
  expect(calls.some((call) => call.path.includes("/budget/plan"))).toBe(false);
});

test("saving notes keeps an amount another device changed while the editor was open", async () => {
  stubMatchMedia((query) => query === "(min-width: 72rem)");
  let stream!: EventTarget;
  vi.stubGlobal("EventSource", class extends EventTarget { constructor() { super(); stream = this; } close() {} });
  let amountCents = -340_00;
  const calls = serve({
    "GET /api/v1/transactions/search": () => ({ transactions: [row({ amountCents })], nextCursor: null, totals: { ...totals, spendingCents: -amountCents } }),
    "PATCH /api/v1/transactions/t-1": ({ body }: Call) => (body as { expectedUpdatedAt: number }).expectedUpdatedAt === 2
      ? { transaction: row({ amountCents: -500_00, notes: "Lunch", updatedAt: 3 }) }
      : Response.json({ error: "Someone changed this.", code: "transaction_changed", transaction: row({ amountCents: -500_00, updatedAt: 2 }), changedBy: "Asha" }, { status: 409 }),
  });
  renderPage("/transactions", <><SessionSync /><TransactionsPage /></>);
  fireEvent.click(await screen.findByRole("button", { name: /^Edit Swiggy,/ }));
  amountCents = -500_00;
  stream.dispatchEvent(new Event("ledger"));
  await within(screen.getByRole("region", { name: "Register totals" })).findByText("₹500");
  fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Lunch" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.filter((call) => call.method === "PATCH").map((call) => call.body)).toEqual([
    { notes: "Lunch", expectedUpdatedAt: 1 }, { notes: "Lunch", expectedUpdatedAt: 2 },
  ]));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

test.each([
  ["row editor", /^Edit Swiggy,/, "72rem"], ["details", /^Transaction details for Swiggy,/, "40rem"],
])("in the %s, a field someone else changed meanwhile asks whose to keep", async (_, open, width) => {
  stubMatchMedia((query) => query === `(min-width: ${width})`);
  const theirs = row({ amountCents: -500_00, notes: "Team lunch", updatedAt: 2 });
  const calls = serve({
    "PATCH /api/v1/transactions/t-1": ({ body }: Call) => (body as { expectedUpdatedAt: number }).expectedUpdatedAt === 2
      ? { transaction: { ...theirs, amountCents: -400_00, updatedAt: 3 }, changeId: 5 }
      : Response.json({ error: "Someone changed this.", code: "transaction_changed", transaction: theirs, changedBy: "Asha" }, { status: 409 }),
  });
  const bodies = () => calls.filter((call) => call.method === "PATCH").map((call) => call.body);
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: open }));
  const amount = await screen.findByLabelText<HTMLInputElement>("Amount");
  const change = () => {
    fireEvent.change(amount, { target: { value: "400" } });
    fireEvent.submit(amount.closest("form")!);
  };
  change();
  const ask = () => screen.findByRole("alertdialog", { name: "Asha changed the amount to -₹500 while you were editing." });
  // Closing the question keeps what was typed.
  fireEvent.keyDown(await ask(), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(amount.value).toBe("400");

  fireEvent.submit(amount.closest("form")!);
  fireEvent.click(within(await ask()).getByRole("button", { name: "Save mine" }));
  await waitFor(() => expect(bodies()).toEqual([1, 1, 2].map((expectedUpdatedAt) => ({ amountCents: -400_00, expectedUpdatedAt }))));
  await waitFor(() => expect(screen.queryByLabelText("Amount")).toBeNull());
});

test.each([
  ["row editor", /^Edit Swiggy,/, "72rem"], ["details", /^Transaction details for Swiggy,/, "40rem"],
])("in the %s, Use that change loads the other version and later edits start from it", async (_, open, width) => {
  stubMatchMedia((query) => query === `(min-width: ${width})`);
  const theirs = row({ amountCents: -500_00, notes: "Team lunch", updatedAt: 2 });
  const calls = serve({
    "PATCH /api/v1/transactions/t-1": ({ body }: Call) => (body as { expectedUpdatedAt: number }).expectedUpdatedAt === 2
      ? { transaction: theirs, changeId: 5 }
      : Response.json({ error: "Someone changed this.", code: "transaction_changed", transaction: theirs, changedBy: "Asha" }, { status: 409 }),
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: open }));
  const amount = await screen.findByLabelText<HTMLInputElement>("Amount");
  fireEvent.change(amount, { target: { value: "400" } });
  fireEvent.submit(amount.closest("form")!);
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Use that change" }));
  await waitFor(() => expect(amount.value).toBe("500.00"));
  const notes = screen.getByLabelText<HTMLInputElement>("Notes");
  expect(notes.value).toBe("Team lunch");
  fireEvent.change(notes, { target: { value: "Lunch" } });
  fireEvent.submit(amount.closest("form")!);
  await waitFor(() => expect(calls.filter((call) => call.method === "PATCH").at(-1)?.body).toEqual({ notes: "Lunch", expectedUpdatedAt: 2 }));
});

test("an account link scopes the register and shows its working balance", async () => {
  const calls = serve();
  renderPage("/transactions", <TransactionsPage />, "/transactions?accounts=a-hdfc&range=year");

  expect(await screen.findByRole("heading", { name: "HDFC Savings" })).toBeTruthy();
  expect(screen.getByText("Working balance")).toBeTruthy();
  await waitFor(() => expect(calls.some((call) => call.path.includes("accountId=a-hdfc"))).toBe(true));
  expect(calls.some((call) => call.path.includes("metric="))).toBe(false);
});

test.each([false, true])("bulk categorisation excludes transfers on narrow and wide registers (wide %s)", async (wide) => {
  stubMatchMedia(() => wide);
  const transfer = row({ id: "pair", payeeName: "Transfer", transferGroupId: "pair", transferAccountId: "a-card" });
  const calls = serve({
    "GET /api/v1/transactions/search": { transactions: [rows[0], transfer], nextCursor: null, totals },
    "POST /api/v1/transactions/bulk-update": {},
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  expect(screen.getByText("1 selected")).toBeTruthy();
  expect(screen.getByText("1 transaction selected").getAttribute("role")).toBe("status");
  // Its tick says that all are chosen, so its name stays.
  expect(screen.getByRole("checkbox", { name: "Select all" }).getAttribute("aria-checked")).toBe("true");
  expect(screen.queryByRole("checkbox", { name: /^Select Transfer/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Category" }));
  fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));
  await waitFor(() => expect(calls.filter((call) => call.method !== "GET")).toEqual([
    { method: "POST", path: "/api/v1/transactions/bulk-update", body: { transactionIds: ["t-1"], patch: { categoryId: "c-food" } } },
  ]));
});

test("an Activity search link issues only its requested query", async () => {
  const calls = serve();
  renderPage("/transactions", <TransactionsPage />, "/transactions?q=food");
  await waitFor(() => expect(calls.filter((c) => c.path.includes("query=food"))).toHaveLength(1));
  expect(calls.filter((c) => c.path.startsWith("/api/v1/transactions/search"))).toHaveLength(1);
});

test("a broken transaction link offers a retry without hiding the register", async () => {
  let failed = false;
  serve({
    "GET /api/v1/transactions/t-1": () => {
      if (failed) return { transaction: rows[0] };
      failed = true;
      return Response.json({ error: "Temporarily unavailable" }, { status: 503 });
    },
  });
  renderPage("/transactions", <TransactionsPage />, "/transactions?transaction=t-1");
  const retry = await screen.findByRole("button", { name: "Retry transaction" });
  expect(await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ })).toBeTruthy();
  fireEvent.click(retry);
  expect(await screen.findByRole("dialog")).toBeTruthy();
});

test("a rejected pending-to-cleared change explains the failure and keeps the row pending", async () => {
  serve({
    "GET /api/v1/transactions/search": { transactions: [row({ cleared: false })], nextCursor: null, totals },
    "PATCH /api/v1/transactions/t-1": Response.json({ error: "Could not mark this entry cleared." }, { status: 422 }),
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /^Mark Swiggy cleared,/ }));
  expect(await screen.findByText("Could not mark this entry cleared.")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Mark Swiggy cleared,/ })).toBeTruthy();
});

test("loading the next page keeps the first page's totals and rows", async () => {
  const calls = serve({
    "GET /api/v1/transactions/search": ({ path }: Call) => path.includes("cursor=next")
      ? { transactions: [rows[1]], nextCursor: null }
      : { transactions: [rows[0]], nextCursor: "next", totals },
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  expect(await screen.findByRole("button", { name: /^Transaction details for Salary,/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Transaction details for Swiggy,/ })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Register totals" })).getByText("₹340")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  expect(calls.filter((c) => c.path.includes("totals=register"))).toHaveLength(1);
});

test("a delayed refresh after saving one row preserves the next row's draft and focus", async () => {
  stubMatchMedia(query => query === "(min-width: 72rem)");
  const refresh = deferred<typeof bootstrap>();
  let reads = 0;
  serve({
    "GET /api/v1/bootstrap": () => ++reads === 1 ? bootstrap : refresh.promise,
    "PATCH /api/v1/transactions/t-1": { transaction: row({ notes: "Lunch" }) },
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /^Edit Swiggy,/ }));
  fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Lunch" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(reads).toBe(2));
  fireEvent.click(screen.getByRole("button", { name: /^Edit Salary,/ }));
  const notes = screen.getByLabelText("Notes");
  notes.focus();
  fireEvent.change(notes, { target: { value: "Unfinished" } });
  refresh.resolve(bootstrap);
  await screen.findByText("Changes saved");
  await new Promise(requestAnimationFrame);
  expect(screen.getByDisplayValue("Unfinished")).toBe(document.activeElement);
});

test("a failed bulk categorisation keeps the rows selected for a retry", async () => {
  const batch = Array.from({ length: 3 }, (_, i) => row({ id: String(i), payeeName: "Cafe " + i }));
  let attempts = 0;
  const calls = serve({
    "GET /api/v1/transactions/search": { transactions: batch, nextCursor: null, totals },
    "POST /api/v1/transactions/bulk-update": () => ++attempts === 1 ? Response.json({}, { status: 503 }) : {},
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  const apply = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Category" }));
    fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));
  };
  await apply();
  await screen.findByText("Categorised 0 of 3 transactions. Retry the remaining selection.");
  expect(screen.getByText("3 selected")).toBeTruthy();
  await apply();
  await waitFor(() => expect(screen.queryByText("3 selected")).toBeNull());
  expect(calls.filter(c => c.method === "POST").map(c => (c.body as { transactionIds: string[] }).transactionIds)).toEqual([["0", "1", "2"], ["0", "1", "2"]]);
});

test("a selected row deleted elsewhere leaves the selection, so the retry succeeds", async () => {
  let listed = [row({ id: "gone", payeeName: "Uber" }), row({ id: "kept", payeeName: "Rapido" })];
  const calls = serve({
    "GET /api/v1/transactions/search": () => ({ transactions: listed, nextCursor: null, totals }),
    "POST /api/v1/transactions/bulk-update": ({ body }: Call) => {
      if (!(body as { transactionIds: string[] }).transactionIds.includes("gone")) return {};
      listed = listed.filter(t => t.id !== "gone");
      return Response.json({ code: "transaction_not_found" }, { status: 404 });
    },
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  const apply = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Category" }));
    fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));
  };
  await apply();
  await screen.findByText("1 selected");
  await apply();
  await screen.findByText("Set 1 transaction to Dining out");
  expect(calls.filter(c => c.method === "POST").map(c => (c.body as { transactionIds: string[] }).transactionIds)).toEqual([["gone", "kept"], ["kept"]]);
});

test("a complete custom range starts loading while bootstrap is pending", async () => {
  const boot = deferred<typeof bootstrap>();
  const calls = serve({ "GET /api/v1/bootstrap": () => boot.promise });
  renderPage("/transactions", <TransactionsPage />, "/transactions?range=custom&start=2026-11-02&end=2026-11-03");
  await waitFor(() => expect(calls.some(c => c.path.includes("startDate=2026-11-02&endDate=2026-11-03"))).toBe(true));
  boot.resolve(bootstrap);
  await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ });
  expect(calls.filter(c => c.path.includes("transactions/search"))).toHaveLength(1);
});

test("typing debounces Activity search and cancels the superseded GET", async () => {
  const pending = deferred<{ transactions: Transaction[]; nextCursor: null }>();
  let first: AbortSignal | null | undefined;
  const calls = serve({
    "GET /api/v1/transactions/search": (call: Call, init: RequestInit) => {
      if (call.path.includes("query=coffee")) return { transactions: rows, nextCursor: null, totals };
      first = init.signal;
      return pending.promise;
    },
  });
  renderPage("/transactions", <TransactionsPage />);
  await waitFor(() => expect(first?.aborted).toBe(false));
  const search = screen.getByLabelText("Search transactions");
  fireEvent.change(search, { target: { value: "co" } });
  fireEvent.change(search, { target: { value: "coffee" } });
  expect(first?.aborted).toBe(false);
  await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ });
  expect(first?.aborted).toBe(true);
  expect(calls.filter(c => c.path.includes("transactions/search"))).toHaveLength(2);
  pending.resolve({ transactions: [], nextCursor: null });
});

test("a save closes the editor on the confirmed row and the totals follow when the refresh lands", async () => {
  stubMatchMedia((query) => query === "(min-width: 72rem)");
  const refresh = deferred<unknown>();
  let saved = false;
  serve({
    "GET /api/v1/transactions/search": () => (saved ? refresh.promise : { transactions: rows, nextCursor: "next", totals }),
    "PATCH /api/v1/transactions/t-1": () => { saved = true; return { transaction: row({ amountCents: -500_00 }) }; },
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /^Edit Swiggy,/ }));
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const shown = await screen.findByRole("button", { name: /^Edit Swiggy,/ });
  expect(shown.closest("[data-row-id]")?.textContent).toContain("500");
  const strip = within(screen.getByRole("region", { name: "Register totals" }));
  expect(strip.getByText("₹340")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Load more" }).disabled).toBe(true);
  refresh.resolve({ transactions: [row({ amountCents: -500_00 }), rows[1]], nextCursor: null, totals: { ...totals, spendingCents: 500_00 } });
  expect(await strip.findByText("₹500")).toBeTruthy();
});

test.each([
  ["row editor", /^Edit Swiggy,/, "72rem"], ["details", /^Transaction details for Swiggy,/, "40rem"],
])("a new amount in the %s stays spending, and a refused save keeps the draft and says why", async (_, open, width) => {
  stubMatchMedia(query => query === `(min-width: ${width})`);
  const calls = serve({ "PATCH /api/v1/transactions/t-1": Response.json({ error: "The month is closed." }, { status: 422 }) });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: open }));
  const amount = await screen.findByLabelText<HTMLInputElement>("Amount");
  fireEvent.change(amount, { target: { value: "400" } });
  fireEvent.submit(amount.closest("form")!);
  expect((await screen.findByRole("alert")).textContent).toBe("The month is closed.");
  expect(screen.getByLabelText<HTMLInputElement>("Amount").value).toBe("400");
  expect(calls.filter(c => c.method === "PATCH").map(c => c.body)).toEqual([{ amountCents: -400_00, expectedUpdatedAt: 1 }]);
});

test("when only one batch of a bulk edit saves, the rest stay selected", async () => {
  const batch = Array.from({ length: BULK_UPDATE_MAX + 1 }, (_, i) => row({ id: String(i) }));
  serve({
    "GET /api/v1/transactions/search": { transactions: batch, nextCursor: null, totals },
    "POST /api/v1/transactions/bulk-update": ({ body }: Call) =>
      (body as { transactionIds: string[] }).transactionIds.length === 1 ? Response.json({}, { status: 503 }) : {},
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Category" }));
  fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));
  await screen.findByText(`Categorised ${BULK_UPDATE_MAX} of ${BULK_UPDATE_MAX + 1} transactions. Retry the remaining selection.`);
  expect(screen.getByText("1 selected")).toBeTruthy();
}, 20_000);

test("the filters leave a category out and offer archived accounts last", async () => {
  const calls = serve({ "GET /api/v1/accounts": { accounts: [{ ...bootstrap.accounts[0]!, id: "a-old", name: "Old bank", archived: true, sortOrder: -1 }, ...bootstrap.accounts] } });
  renderPage("/transactions", <TransactionsPage />, "/transactions?range=all");
  await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ });
  fireEvent.click(screen.getByRole("button", { name: /^Filter/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Except category: Any" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /Dining out/ }));
  await waitFor(() => expect(calls.at(-1)?.path).toContain("excludeCategoryId=c-food"));
  fireEvent.click(screen.getByRole("button", { name: "Back to all filters" }));
  fireEvent.click(await screen.findByRole("button", { name: "Account: Any" }));
  const old = await screen.findByRole("checkbox", { name: /Old bank.*Archived/ });
  expect(within(screen.getByRole("group", { name: "Account choices" })).getAllByRole("checkbox").at(-1)).toBe(old);
  fireEvent.click(old);
  await waitFor(() => expect(calls.at(-1)?.path).toMatch(/accountId=a-old.*excludeCategoryId=c-food/));
  fireEvent.click(screen.getByRole("button", { name: /Remove Except: Dining out filter/ }));
  await waitFor(() => expect(calls.at(-1)?.path).not.toContain("excludeCategoryId"));
});

test("Undo is offered after categorising several transactions and after deleting one", async () => {
  const calls = serve({
    "GET /api/v1/transactions/search": { transactions: [rows[0]], nextCursor: null, totals },
    "GET /api/v1/transactions/t-1": { transaction: rows[0], addedBy: null },
    "POST /api/v1/transactions/bulk-update": { transactions: [], changedCount: 1, changeId: 7 },
    "DELETE /api/v1/transactions/t-1": { deleted: true, id: "t-1", removedIds: ["t-1"], changeId: 8 },
    "POST /api/v1/changes/undo": {},
  });
  renderPage("/transactions", <TransactionsPage />, "/transactions?transaction=t-1");
  const undo = async (title: string) => {
    await screen.findByText(title);
    fireEvent.click(await screen.findByText("Undo"));
    await screen.findByText(`Undid: ${title}`);
  };
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /^Delete/ }));
  await undo("Transaction deleted");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Category" }));
  fireEvent.click(await screen.findByRole("option", { name: /Dining out/ }));
  await undo("Set 1 transaction to Dining out");
  expect(calls.filter((call) => call.path === "/api/v1/changes/undo").map((call) => call.body)).toEqual([{ id: 8 }, { id: 7 }]);
});

test("Invested and refunds are named in the totals", async () => {
  serve({ "GET /api/v1/transactions/search": { transactions: rows, nextCursor: null, totals: { ...totals, investingCents: 15_000_00, refundsCents: 40_00 } } });
  renderPage("/transactions", <TransactionsPage />);
  const strip = await screen.findByRole("region", { name: "Register totals" });
  expect((await within(strip).findByText("Invested")).parentElement!.textContent).toContain("₹15,000");
  expect(within(strip).getByText("Net spending")).toBeTruthy();
});

test("empty dates say which dates, and offer the rest", async () => {
  const calls = serve({ "GET /api/v1/transactions/search": { transactions: [], nextCursor: null, totals: { ...totals, entryCount: 0 } } });
  renderPage("/transactions", <TransactionsPage />, "/transactions?range=custom&start=2020-01-01&end=2020-01-31");
  expect(await screen.findByText(/^No transactions between .*2020 and .*2020\.$/)).toBeTruthy();
  expect(screen.queryByText("No transactions yet.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show all dates" }));
  await waitFor(() => expect(calls.some((call) => call.path.includes("startDate=1900-01-01"))).toBe(true));
  expect(await screen.findByText("No transactions yet.")).toBeTruthy();
});

test("bad dates in a link are left out, and the page says so", async () => {
  serve();
  renderPage("/transactions", <TransactionsPage />, "/transactions?range=fortnight&start=2026-02-31");
  expect(await screen.findByText(/dates in this link are not valid/)).toBeTruthy();
  expect(await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ })).toBeTruthy();
});

test("deleting a bill's payment says before and after that the bill is due again", async () => {
  const paid = { ...rows[0], recurrenceId: "b-rent" };
  const dueAgain = [{ billId: "b-rent", name: "Rent", dueDate: "2026-12-01" }];
  serve({
    "GET /api/v1/transactions/search": { transactions: [paid], nextCursor: null, totals },
    "GET /api/v1/transactions/t-1": { transaction: paid, addedBy: null },
    "GET /api/v1/transactions/t-1/delete-preview": { removedIds: ["t-1"], dueAgain },
    "DELETE /api/v1/transactions/t-1": { deleted: true, id: "t-1", removedIds: ["t-1"], changeId: 8, dueAgain },
  });
  renderPage("/transactions", <TransactionsPage />, "/transactions?transaction=t-1");
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const question = await screen.findByRole("alertdialog");
  await waitFor(() => expect(question.textContent).toContain("Rent will be due again on 1 Dec 2026. You can undo this"));
  fireEvent.click(within(question).getByRole("button", { name: "Delete" }));
  expect(await screen.findByText("Transaction deleted. Rent is due again on 1 Dec 2026.")).toBeTruthy();
});

test("the delete question names the entry", async () => {
  serve();
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  const question = await screen.findByRole("alertdialog", { name: "Delete Swiggy (₹340.00)?" });
  expect(question.textContent).toContain("You can undo this right away, or later in History.");
});

test("a row deleted elsewhere while it is edited says so", async () => {
  stubMatchMedia((query) => query === "(min-width: 72rem)");
  let stream!: EventTarget;
  vi.stubGlobal("EventSource", class extends EventTarget { constructor() { super(); stream = this; } close() {} });
  let left = rows;
  serve({
    "GET /api/v1/transactions/search": () => ({ transactions: left, nextCursor: null, totals }),
    "GET /api/v1/transactions/t-1": () => Response.json({ error: "This transaction was deleted. You can restore it in History.", code: "transaction_not_found" }, { status: 404 }),
  });
  renderPage("/transactions", <><SessionSync /><TransactionsPage /></>);
  fireEvent.click(await screen.findByRole("button", { name: /^Edit Swiggy,/ }));
  await screen.findByRole("row", { name: "Editing Swiggy" });
  left = [rows[1]!];
  stream.dispatchEvent(new MessageEvent("ledger", { data: "null" }));
  expect(await screen.findByText("This transaction was deleted. You can restore it in History.")).toBeTruthy();
  expect(screen.queryByRole("row", { name: "Editing Swiggy" })).toBeNull();
});

test.each([["list", "40rem"], ["table", "72rem"]])("in the %s, rows that share a payee have no two buttons with one name", async (_, width) => {
  stubMatchMedia((query) => query === `(min-width: ${width})`);
  const pending = { cleared: false };
  serve({ "GET /api/v1/transactions/search": { transactions: [row(pending), row({ ...pending, id: "t-3", amountCents: -120_00 })], nextCursor: null, totals } });
  renderPage("/transactions", <TransactionsPage />);
  await screen.findAllByRole("button", { name: /^Mark Swiggy cleared,/ });
  const names = [...document.querySelectorAll('button[aria-label*="Swiggy"], [role="checkbox"][aria-label*="Swiggy"]')].map((control) => control.getAttribute("aria-label"));
  expect(names).toHaveLength(8);
  expect(new Set(names).size).toBe(8);
});

const checked = { reconciledAt: Date.parse("2026-12-05T06:00:00Z") };
const refusal = () => Response.json({ error: "Already reconciled", code: "entry_reconciled", details: checked, ...checked }, { status: 409 });

test("an entry in a checked balance carries a named lock, and changing its amount asks first", async () => {
  stubMatchMedia((query) => query === "(min-width: 72rem)");
  const calls = serve({
    "GET /api/v1/transactions/search": { transactions: [row(checked)], nextCursor: null, totals },
    "PATCH /api/v1/transactions/t-1": ({ body }: Call) => (body as { changeReconciled?: boolean }).changeReconciled
      ? { transaction: row({ amountCents: -400_00 }), changeId: 5 } : refusal(),
  });
  renderPage("/transactions", <TransactionsPage />);
  expect(await screen.findByRole("img", { name: /^Balance checked on .*5 Dec/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Edit Swiggy,/ }));
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "400" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  const cancelled = within(await screen.findByRole("alertdialog"));
  expect(cancelled.getByText(/^You checked a balance that includes this entry on .*5 Dec.*that balance will be wrong\.$/)).toBeTruthy();
  fireEvent.click(cancelled.getByRole("button", { name: "Cancel" }));
  await screen.findByText("Nothing was changed.");
  expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Go ahead" }));
  await waitFor(() => expect(calls.filter((call) => call.method === "PATCH").at(-1)?.body).toMatchObject({ amountCents: -400_00, changeReconciled: true }));
});

test("deleting an entry in a checked balance asks, then sends the answer", async () => {
  const calls = serve({
    "GET /api/v1/transactions/search": { transactions: [row(checked)], nextCursor: null, totals },
    "GET /api/v1/transactions/t-1/delete-preview": { dueAgain: [] },
    "DELETE /api/v1/transactions/t-1": ({ path }: Call) => path.endsWith("?changeReconciled=true")
      ? { deleted: true, id: "t-1", removedIds: ["t-1"], changeId: 6 } : refusal(),
  });
  renderPage("/transactions", <TransactionsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /^Transaction details for Swiggy,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: /^Delete/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Go ahead" }));
  await waitFor(() => expect(calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual([
    "/api/v1/transactions/t-1", "/api/v1/transactions/t-1?changeReconciled=true",
  ]));
});

async function openMore(item: string) {
  fireEvent.click(await screen.findByRole("button", { name: "More…" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

test("a selection can be marked cleared or pending", async () => {
  const calls = serve({
    "POST /api/v1/transactions/bulk-update": { transactions: [], changedCount: 2, changeId: 7 },
  });
  const say = vi.spyOn(toast, "add");
  renderPage("/transactions", <TransactionsPage />);
  const pick = async () => fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  const said = async (title: string) => {
    await waitFor(() => expect(say).toHaveBeenCalledWith(expect.objectContaining({ title })));
    await waitFor(() => expect(screen.queryByText("2 selected")).toBeNull());
  };
  await pick();
  fireEvent.click(screen.getByRole("button", { name: "Mark cleared" }));
  await said("Marked 2 transactions cleared");

  await pick();
  await openMore("Mark pending");
  await said("Marked 2 transactions pending");
  expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual(
    [{ cleared: true }, { cleared: false }].map((patch) => ({ transactionIds: ["t-1", "t-2"], patch })));
});

test("a selection can be given a payee or moved to an open account", async () => {
  const closed = { ...bootstrap.accounts[1]!, id: "a-old", name: "Old wallet", archived: true };
  const calls = serve({
    "GET /api/v1/accounts": { accounts: [...bootstrap.accounts, closed] },
    "POST /api/v1/transactions/bulk-update": { transactions: [], changedCount: 2, changeId: 7 },
  });
  const say = vi.spyOn(toast, "add");
  renderPage("/transactions", <TransactionsPage />);
  const pick = async () => fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  const said = (title: string) => waitFor(() => expect(say).toHaveBeenCalledWith(expect.objectContaining({ title })));
  await pick();
  await openMore("Change payee");
  const payee = await screen.findByLabelText("Payee");
  fireEvent.change(payee, { target: { value: "Zomato" } });
  fireEvent.submit(payee.closest("form")!);
  await said("Changed the payee of 2 transactions to Zomato");

  await pick();
  await openMore("Move account");
  fireEvent.click(await screen.findByLabelText("To account"));
  await screen.findByRole("option", { name: "Amex" });
  expect(screen.queryByRole("option", { name: "Old wallet" })).toBeNull();
  const option = screen.getByRole("option", { name: "Amex" });
  fireEvent.pointerDown(option, { pointerType: "mouse" });
  fireEvent.click(option);
  fireEvent.click(await screen.findByRole("button", { name: "Move" }));
  await said("Moved 2 transactions to Amex");

  expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual(
    [{ payeeName: "Zomato" }, { accountId: "a-card" }].map((patch) => ({ transactionIds: ["t-1", "t-2"], patch })));
});

test("deleting a selection deletes the rows that were selected, asks once about a checked balance, and keeps them selected when refused", async () => {
  let stream!: EventTarget;
  vi.stubGlobal("EventSource", class extends EventTarget { constructor() { super(); stream = this; } close() {} });
  let listed = rows;
  let refuse = true;
  const calls = serve({
    "GET /api/v1/transactions/search": () => ({ transactions: listed, nextCursor: null, totals }),
    "POST /api/v1/transactions/bulk-delete": ({ body }: Call) => refuse ? Response.json({ error: "The month is closed." }, { status: 422 })
      : (body as { changeReconciled?: boolean }).changeReconciled
        ? { deletedCount: 2, removedIds: ["t-1", "t-2"], changeId: 9, dueAgain: [{ billId: "b-rent", name: "Rent", dueDate: "2026-12-01" }] } : refusal(),
  });
  renderPage("/transactions", <><SessionSync /><TransactionsPage /></>);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  await openMore("Delete selected");
  const question = await screen.findByRole("alertdialog", { name: "Delete 2 selected transactions?" });
  expect(question.textContent).toContain("You can undo this in History.");

  // One row arrives and one leaves while the question is open. The number asked about is the number sent.
  listed = [rows[1]!, row({ id: "t-3", payeeName: "Uber" })];
  stream.dispatchEvent(new MessageEvent("ledger", { data: "null" }));
  await screen.findAllByText("Uber");
  fireEvent.click(within(question).getByRole("button", { name: "Delete" }));
  expect((await within(question).findByRole("alert")).textContent).toBe("The month is closed.");

  refuse = false;
  fireEvent.click(within(question).getByRole("button", { name: "Delete" }));
  await screen.findByText(/^You checked a balance that includes some of these entries on/);
  fireEvent.click(screen.getByRole("button", { name: "Go ahead" }));
  expect(await screen.findByText("Deleted 2 transactions. Rent is due again on 1 Dec 2026.")).toBeTruthy();
  const transactionIds = ["t-1", "t-2"];
  expect(calls.filter((call) => call.method === "POST").map((call) => call.body)).toEqual([
    { transactionIds }, { transactionIds }, { transactionIds, changeReconciled: true },
  ]);
});
