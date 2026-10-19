/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { api, ApiError } from "@/lib/api";
import { setActiveCurrencyMetadata, setCurrencyRegistry } from "@/lib/money";
import type { Transaction, TransactionTag } from "@/lib/types";
import { ANNOTATION_FIELDS, OPEN_ROW_FIELDS, TRANSFER_LEG_FIELDS } from "@/test/editableFields";

import { groupByDate, registerBlocks } from "./filters";
import { RegisterTable } from "./RegisterTable";
import type { UnsavedRowEdits } from "./TransactionDetailDialog";

const trackTxnEdit = vi.fn();
vi.mock("@/undo/UndoProvider", () => ({
  useUndo: () => ({ trackTxnCategory: vi.fn(), trackTxnEdit }),
}));

const MINUS = "−";

const row = (extra: Partial<Transaction>): Transaction => ({
  id: "t1", date: "2026-09-15", occurredAt: null, payeeName: "Fresh Mart", amountCents: -1_200_00,
  notes: null, accountId: "savings", categoryId: "food", cleared: true, tags: [], editableFields: OPEN_ROW_FIELDS, ...extra,
}) as Transaction;

const spend = row({ id: "spend" });
const salary = row({ id: "salary", payeeName: "Acme Payroll", amountCents: 90_000_00, categoryId: null });
const locked = row({ id: "locked", payeeName: "Rent Co", amountCents: -30_000_00, reconciled: true, editableFields: ANNOTATION_FIELDS });
const ramen = row({ id: "ramen", payeeName: "Ichiran", amountCents: -3_500, accountId: "tokyo" });
const groceriesTag: TransactionTag = { id: "tag-groceries", name: "Groceries", color: null };
const knownTags: TransactionTag[] = [groceriesTag];
/** The rows the last render showed; GET /transactions/{id} answers from them. */
let served: Transaction[] = [];

beforeEach(() => {
  setActiveCurrencyMetadata("INR", 2);
  setCurrencyRegistry([{ code: "INR", minorDigits: 2 }, { code: "JPY", minorDigits: 0 }]);
  trackTxnEdit.mockReset();
  // The tag picker's command list measures itself.
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(api, "get").mockImplementation((path: string) => {
    const id = /^\/api\/v1\/transactions\/([^/?]+)$/.exec(path)?.[1];
    if (id) return Promise.resolve({ transaction: served.find((t) => t.id === id), revision: `rev-${id}` });
    if (path === "/api/v1/payees") return Promise.resolve({ payees: [] });
    if (path === "/api/v1/tags") return Promise.resolve({ tags: knownTags });
    if (path.startsWith("/api/v1/overview")) return Promise.resolve({ period: { today: "2026-09-20", month: "2026-09" } });
    return Promise.resolve({});
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function show(rows: Transaction[], options: {
  showAccount?: boolean;
  onTagFilter?: (tag: TransactionTag) => void;
  onTransactionDetails?: (transaction: Transaction, unsaved?: UnsavedRowEdits) => void;
} = {}) {
  served = rows;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RegisterTable
        blocks={registerBlocks(groupByDate(rows))}
        categoryGroups={[{ group: "Needs", categories: [{ id: "food", name: "Groceries" }] }]}
        categoryName={(id) => (id === "food" ? "Groceries" : null)}
        accountName={(id) => (id === "tokyo" ? "Tokyo Wallet" : "HDFC Savings")}
        accountCurrency={(id) => (id === "tokyo" ? "JPY" : "INR")}
        showAccount={options.showAccount ?? false}
        entryCount={rows.length}
        selection={{ isSelected: () => false, toggle: vi.fn(), setMany: vi.fn() }}
        onTransactionDetails={options.onTransactionDetails ?? vi.fn()}
        onTagFilter={options.onTagFilter}
      />
    </QueryClientProvider>,
  );
}

function rowOf(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-row-id="${id}"]`);
  if (!element) throw new Error(`no row ${id}`);
  return element;
}

function cell(id: string, column: string): HTMLElement {
  const element = rowOf(id).querySelector<HTMLElement>(`[data-col="${column}"]`);
  if (!element) throw new Error(`no ${column} cell in ${id}`);
  return element;
}

const amountOf = (id: string) => cell(id, "amount").querySelector<HTMLElement>("[data-flow]");
const headers = () => screen.getAllByRole("columnheader").map((head) => head.textContent).filter((text) => text && text !== "Select");

async function openEditor(name: string): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole("button", { name: `Edit ${name}` }));
  const editor = await screen.findByRole("row", { name: `Editing ${name}` });
  await waitFor(() => expect(api.get).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/v1\/transactions\/[^/]+$/)));
  return editor;
}

test("one signed Amount column: spending in ink with a minus sign, money in green with a plus", () => {
  show([spend, salary]);
  expect(headers()).toEqual(["Date", "Payee", "Category", "Notes", "Amount"]);
  expect(amountOf("spend")?.textContent).toBe(`${MINUS}₹1,200.00`);
  expect(amountOf("spend")?.getAttribute("data-cents")).toBe("-120000");
  expect(amountOf("spend")?.className).toContain("text-foreground");
  expect(amountOf("spend")?.className).not.toMatch(/text-(positive|destructive)/);
  expect(amountOf("salary")?.textContent).toBe("+₹90,000.00");
  expect(amountOf("salary")?.className).toContain("text-positive");
});

test("a yen account shows no minor digits and edits at its own scale", async () => {
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: ramen });
  show([ramen]);
  expect(amountOf("ramen")?.textContent).toBe(`${MINUS}¥3,500`);
  const editor = await openEditor("Ichiran");
  const amount = within(editor).getByLabelText("Amount");
  expect(amount).toHaveProperty("value", "3500");
  fireEvent.change(amount, { target: { value: "4000" } });
  fireEvent.submit(editor);
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/ramen", { amountCents: -4000 }, { "If-Match": "\"rev-ramen\"" }));
});

test("Notes holds only what a person wrote; the source badge sits with the payee", () => {
  show([row({ id: "sms", origin: "mcp", notes: "Dinner" })]);
  expect(within(cell("sms", "payee")).getByText("Assistant")).toBeTruthy();
  expect(cell("sms", "notes").textContent).toContain("Dinner");
  expect(cell("sms", "notes").textContent).not.toContain("Assistant");
});

test("the Account column shows only when Activity spans more than one account, before Amount", () => {
  show([spend], { showAccount: true });
  expect(headers()).toEqual(["Date", "Payee", "Category", "Notes", "Account", "Amount"]);
  expect(cell("spend", "account").textContent).toBe("HDFC Savings");
  cleanup();
  show([spend], { showAccount: false });
  expect(headers()).not.toContain("Account");
  expect(rowOf("spend").querySelector("[data-col=account]")).toBeNull();
});

test("an uncleared row shows a Pending clock after the amount, and a click marks it cleared", async () => {
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: { ...spend, cleared: true } });
  show([row({ id: "waiting", cleared: false }), spend, locked]);
  const pending = within(cell("waiting", "amount")).getByRole("button", { name: "Pending. Mark cleared" });
  expect(pending.querySelector("svg")).not.toBeNull();
  expect(within(cell("spend", "amount")).queryByRole("button")).toBeNull();
  expect(cell("locked", "amount").querySelector("[data-row-state=reconciled]")?.textContent).toBe("Reconciled");
  fireEvent.click(pending);
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/waiting", { cleared: true }));
  expect(screen.queryByRole("row", { name: /^Editing/ })).toBeNull();
});

test("a click edits the row where it sits, and Enter saves only the change with the row's revision", async () => {
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: { ...spend, notes: "Weekly shop" } });
  show([spend, salary]);
  fireEvent.click(cell("spend", "notes"));

  const editor = await screen.findByRole("row", { name: "Editing Fresh Mart" });
  const notes = within(editor).getByLabelText("Notes");
  await waitFor(() => expect(document.activeElement).toBe(notes));
  expect(within(editor).getByLabelText("Amount")).toHaveProperty("value", "1200.00");
  expect(within(editor).getByRole("button", { name: "Outflow" }).getAttribute("aria-pressed")).toBe("true");
  await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/v1/transactions/spend"));

  fireEvent.change(notes, { target: { value: "Weekly shop" } });
  fireEvent.submit(editor);
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/spend", { notes: "Weekly shop" }, { "If-Match": "\"rev-spend\"" }));
  await waitFor(() => expect(screen.queryByRole("row", { name: "Editing Fresh Mart" })).toBeNull());
  expect(trackTxnEdit).toHaveBeenCalledWith(expect.objectContaining({ transactionId: "spend", previousPatch: { notes: null } }));
});

test("the Outflow and Inflow toggle sets the sign, so nobody types a minus", async () => {
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: spend });
  show([spend, salary]);
  const editor = await openEditor("Fresh Mart");
  fireEvent.change(within(editor).getByLabelText("Amount"), { target: { value: "300" } });
  fireEvent.click(within(editor).getByRole("button", { name: "Inflow" }));
  fireEvent.submit(editor);
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/spend", { amountCents: 300_00 }, { "If-Match": "\"rev-spend\"" }));
  await waitFor(() => expect(screen.queryByRole("row", { name: /^Editing/ })).toBeNull());
  // A toggle press never submits the row on its own.
  expect(patch).toHaveBeenCalledTimes(1);

  patch.mockClear();
  const income = await openEditor("Acme Payroll");
  expect(within(income).getByRole("button", { name: "Inflow" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(within(income).getByRole("button", { name: "Outflow" }));
  fireEvent.submit(income);
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/salary", { amountCents: -90_000_00 }, { "If-Match": "\"rev-salary\"" }));
});

test("#name in the notes becomes a tag: a known tag is reused ignoring case, a new one is created, and the token leaves the notes", async () => {
  const created: TransactionTag = { id: "tag-goa", name: "GoaTrip", color: null };
  const post = vi.spyOn(api, "post").mockResolvedValue({ tag: created });
  const put = vi.spyOn(api, "put").mockResolvedValue({ transaction: { ...spend, tags: [groceriesTag, created] }, revision: "rev-tagged" });
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: { ...spend, notes: "Weekly shop" } });
  show([spend]);
  const editor = await openEditor("Fresh Mart");
  await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/v1/tags"));
  await act(async () => { await Promise.resolve(); });

  fireEvent.change(within(editor).getByLabelText("Notes"), { target: { value: "Weekly shop #groceries #GoaTrip" } });
  fireEvent.submit(editor);

  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/spend", { notes: "Weekly shop" }, { "If-Match": "\"rev-tagged\"" }));
  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith("/api/v1/tags", { name: "GoaTrip" });
  expect(put).toHaveBeenCalledWith("/api/v1/transactions/spend/tags", { tagIds: ["tag-groceries", "tag-goa"] }, { "If-Match": "\"rev-spend\"" });
});

test("a tag chip is a button that filters by its tag, and does not open the editor", () => {
  const onTagFilter = vi.fn();
  show([row({ id: "tagged", tags: [groceriesTag] })], { onTagFilter });
  fireEvent.click(within(cell("tagged", "notes")).getByRole("button", { name: "Show transactions tagged Groceries" }));
  expect(onTagFilter).toHaveBeenCalledWith(groceriesTag);
  expect(screen.queryByRole("row", { name: /^Editing/ })).toBeNull();
});

test("+ tag opens the tag picker and writes the whole set with the row's revision", async () => {
  const put = vi.spyOn(api, "put").mockResolvedValue({ transaction: { ...spend, tags: [groceriesTag] }, revision: "rev-2" });
  show([spend]);
  fireEvent.click(within(cell("spend", "notes")).getByRole("button", { name: "Add tag to Fresh Mart" }));
  await waitFor(() => expect(api.get).toHaveBeenCalledWith("/api/v1/transactions/spend"));
  fireEvent.click(await screen.findByRole("option", { name: "Groceries" }));
  await waitFor(() => expect(put).toHaveBeenCalledWith("/api/v1/transactions/spend/tags", { tagIds: ["tag-groceries"] }, { "If-Match": "\"rev-spend\"" }));
  expect(screen.queryByRole("row", { name: /^Editing/ })).toBeNull();
});

test("Escape cancels without a write and gives the keyboard back to the row", async () => {
  const patch = vi.spyOn(api, "patch");
  show([spend]);
  fireEvent.click(screen.getByRole("button", { name: "Edit Fresh Mart" }));
  const editor = await screen.findByRole("row", { name: "Editing Fresh Mart" });
  const notes = within(editor).getByLabelText("Notes");
  fireEvent.change(notes, { target: { value: "Not this" } });
  fireEvent.keyDown(notes, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("row", { name: "Editing Fresh Mart" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit Fresh Mart" })));
  expect(patch).not.toHaveBeenCalled();
});

test("a row that changed since the edit opened is refused and stays open with the reason", async () => {
  vi.spyOn(api, "patch").mockRejectedValue(new ApiError("The transaction changed. Read it again before editing.", 412));
  show([spend]);
  const editor = await openEditor("Fresh Mart");
  fireEvent.change(within(editor).getByLabelText("Notes"), { target: { value: "Late" } });
  fireEvent.submit(editor);
  expect((await within(editor).findByRole("alert")).textContent).toContain("The transaction changed");
  expect(screen.getByRole("row", { name: "Editing Fresh Mart" })).toBeTruthy();
});

test("a reconciled row edits its notes only", async () => {
  show([locked]);
  fireEvent.click(screen.getByRole("button", { name: "Edit Rent Co" }));
  const editor = await screen.findByRole("row", { name: "Editing Rent Co" });
  expect(within(editor).getByLabelText("Notes")).toBeTruthy();
  expect(within(editor).queryByLabelText("Amount")).toBeNull();
  expect(within(editor).queryByRole("button", { name: "Inflow" })).toBeNull();
  expect(within(editor).queryByLabelText("Date")).toBeNull();
  expect(within(editor).queryByLabelText("Payee")).toBeNull();
  expect(within(editor).getByText(/You can change the notes only/)).toBeTruthy();
});

test("a transfer leg edits payee and date but not its category, and a leg the server locks edits nothing", async () => {
  const leg = row({ id: "leg", payeeName: "Rent move", categoryId: null, transferGroupId: "pair", transferAccountId: "card", editableFields: TRANSFER_LEG_FIELDS });
  const frozen = row({ id: "frozen", payeeName: "Card bill", categoryId: null, transferGroupId: "pair-2", transferAccountId: "card", editableFields: [] });
  show([leg, frozen]);
  fireEvent.click(within(rowOf("leg")).getByRole("button", { name: /^Edit/ }));
  const editor = await screen.findByRole("row", { name: /^Editing/ });
  expect(within(editor).getByLabelText("Payee")).toBeTruthy();
  expect(within(editor).getByLabelText("Date")).toBeTruthy();
  expect(within(editor).queryByRole("button", { name: /^Category/ })).toBeNull();
  fireEvent.click(within(editor).getByRole("button", { name: "Cancel" }));

  fireEvent.click(within(rowOf("frozen")).getByRole("button", { name: /^Edit/ }));
  const lockedEditor = await screen.findByRole("row", { name: /^Editing/ });
  for (const label of ["Notes", "Amount", "Date", "Payee"]) expect(within(lockedEditor).queryByLabelText(label)).toBeNull();
});

test("Details carries what the person typed in the row and did not save", async () => {
  const onTransactionDetails = vi.fn();
  show([spend], { onTransactionDetails });
  const editor = await openEditor("Fresh Mart");
  fireEvent.change(within(editor).getByLabelText("Payee"), { target: { value: "Corner Cafe" } });
  fireEvent.click(within(editor).getByRole("button", { name: "Details" }));
  expect(onTransactionDetails).toHaveBeenCalledWith(spend, { payeeName: "Corner Cafe" });
});
