/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { QuickAddDialog } from "@/components/shell/QuickAddDialog";
import { SessionSync } from "@/hooks/useSession";
import type { Transaction } from "@/lib/types";
import { authStatus, bootstrap, type Call, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { SettingsPage } from "./SettingsPage";
import { TransactionsPage } from "./TransactionsPage";

const row = (id: string, payeeName: string, tags: string[]): Transaction => ({
  id, accountId: "a-hdfc", categoryId: "c-food", payeeName, amountCents: -340_00, date: "2026-12-05", occurredAt: null, notes: null, cleared: true,
  origin: "manual", transferAccountId: null, transferGroupId: null, recurrenceId: null, tags, createdAt: 1, updatedAt: 1,
});
const rows = [row("t-1", "Swiggy", ["Goa"]), row("t-2", "Airline", [])];
const totals = {
  incomeCents: 0, spendingCents: 680_00, refundsCents: 0, incomeAfterSpendingCents: -680_00, inflowCents: 0, outflowCents: -680_00, netCents: -680_00, metricCents: null,
  entryCount: 2, uncategorizedCount: 0, groupNets: [], monthNets: [],
};
const signedIn = { ...authStatus, authenticated: true, user: { id: "u", username: "karan", name: "Karan", role: "member" as const } };

beforeEach(() => stubMatchMedia((query) => query === "(min-width: 40rem)"));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const serve = (extra: Record<string, unknown> = {}) => mockServer({
  "GET /api/v1/auth/status": signedIn,
  "GET /api/v1/bootstrap": bootstrap,
  "GET /api/v1/accounts": { accounts: bootstrap.accounts },
  "GET /api/v1/payees": { payees: [] },
  "GET /api/v1/tags": { tags: [{ name: "Goa", count: 3 }, { name: "House", count: 9 }] },
  "GET /api/v1/transactions/search": { transactions: rows, nextCursor: null, totals },
  "PATCH /api/v1/transactions/t-1": ({ body }: Call) => ({ transaction: { ...rows[0], ...body as object } }),
  ...extra,
});
const bodies = (calls: Call[], method: string, path: string) => calls.filter((call) => call.method === method && call.path === path).map((call) => call.body);
const activity = (query = "") => renderPage("/transactions", <><SessionSync /><TransactionsPage /></>, "/transactions" + query);

test("tags in the address filter the list, can be removed and are saved in a report", async () => {
  const calls = serve({ "POST /api/v1/reports/saved": { report: { id: "r", name: "Trip", filters: {} } } });
  activity("?range=all&tag=Goa&exceptTag=House");
  await screen.findByRole("button", { name: "Transaction details for Swiggy" });
  const searches = () => calls.filter((call) => call.path.startsWith("/api/v1/transactions/search")).map((call) => new URLSearchParams(call.path.split("?")[1]));
  expect([searches()[0]!.getAll("tag"), searches()[0]!.getAll("excludeTag")]).toEqual([["Goa"], ["House"]]);
  fireEvent.click(screen.getByRole("button", { name: "Save as report" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Trip" } });
  fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  await waitFor(() => expect(bodies(calls, "POST", "/api/v1/reports/saved")).toEqual([{ name: "Trip", filters: { tag: ["Goa"], excludeTag: ["House"] } }]));
});

test("the filter offers every tag, and choosing one narrows the list", async () => {
  const calls = serve();
  activity("?range=all");
  await screen.findByRole("button", { name: "Transaction details for Swiggy" });
  fireEvent.click(screen.getByRole("button", { name: "Filter" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tag: Any" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: /House/ }));
  await waitFor(() => expect(calls.some((call) => call.path.startsWith("/api/v1/transactions/search") && call.path.includes("tag=House"))).toBe(true));
  expect(await screen.findByText("Remove Tag: House filter")).toBeTruthy();
});

test("saving keeps a tag still being typed, ignores one already there in another case, and undo puts the old ones back", async () => {
  const calls = serve();
  activity();
  fireEvent.click(await screen.findByRole("button", { name: "Transaction details for Swiggy" }));
  const dialog = await screen.findByRole("dialog");
  const input = within(dialog).getByLabelText("Tags", { selector: "input" });
  const save = within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
  fireEvent.change(input, { target: { value: "goa" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(save.disabled).toBe(true);
  fireEvent.change(input, { target: { value: "Food" } });
  fireEvent.keyDown(input, { key: "," });
  expect(within(dialog).getByRole("button", { name: "Remove Food" })).toBeTruthy();
  fireEvent.change(input, { target: { value: "Beach" } });
  fireEvent.click(save);
  const path = "/api/v1/transactions/t-1";
  await waitFor(() => expect(bodies(calls, "PATCH", path)).toEqual([{ tags: ["Goa", "Food", "Beach"] }]));
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(bodies(calls, "PATCH", path).at(-1)).toEqual({ tags: ["Goa"] }));
});

test("tagging the selected transactions adds or removes, and a failure keeps them selected", async () => {
  let fail = true;
  const calls = serve({ "POST /api/v1/transactions/bulk-update": () => (fail ? Response.json({ error: "Busy" }, { status: 503 }) : { transactions: [], changedCount: 2 }) });
  activity();
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  const tag = async (name: "Add" | "Remove") => {
    fireEvent.click(screen.getByRole("button", { name: "Tag" }));
    fireEvent.change(await screen.findByLabelText("Tags", { selector: "input" }), { target: { value: "House" } });
    fireEvent.click(screen.getByRole("button", { name }));
  };
  await tag("Add");
  await screen.findByText(/Tagged 0 of 2 transactions/);
  expect(screen.getByText("2 selected")).toBeTruthy();
  fail = false;
  await tag("Remove");
  await waitFor(() => expect(screen.queryByText("2 selected")).toBeNull());
  expect(bodies(calls, "POST", "/api/v1/transactions/bulk-update")).toEqual([
    { transactionIds: ["t-1", "t-2"], patch: { addTags: ["House"] } }, { transactionIds: ["t-1", "t-2"], patch: { removeTags: ["House"] } },
  ]);
});

test("Settings renames, merges and deletes a tag, and undo takes back that change", async () => {
  const calls = serve({
    "PATCH /api/v1/tags": { tag: "House", changedCount: 3, changeId: 41 }, "DELETE /api/v1/tags": { deleted: true, changedCount: 9, changeId: 42 },
    "POST /api/v1/changes/undo": { id: 43 },
  });
  renderPage("/settings", <><SessionSync /><SettingsPage /></>);
  // The page starts over once it knows who is signed in.
  await screen.findByRole("link", { name: "Household" });
  fireEvent.click(await screen.findByRole("button", { name: "Rename Goa" }));
  const name = screen.getByLabelText("New name for Goa");
  fireEvent.change(name, { target: { value: "Goa 2026" } });
  expect(screen.queryByRole("button", { name: /Merge/ })).toBeNull();
  fireEvent.change(name, { target: { value: "house" } });
  fireEvent.click(screen.getByRole("button", { name: "Merge into House" }));
  await waitFor(() => expect(bodies(calls, "PATCH", "/api/v1/tags")).toEqual([{ tag: "Goa", name: "house" }]));
  fireEvent.click(await screen.findByRole("button", { name: "Delete House" }));
  await screen.findByText("House removed from 9 transactions");
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(bodies(calls, "POST", "/api/v1/changes/undo")).toEqual([{ id: 42 }]));
  expect(calls.filter((call) => call.method === "DELETE").map((call) => call.path)).toEqual(["/api/v1/tags?tag=House"]);
});

test("a new expense is saved with its tags", async () => {
  const calls = serve({ "GET /api/v1/auth/status": { ...signedIn, aiEnabled: false }, "GET /api/v1/payees/suggestions": { suggestions: [] }, "POST /api/v1/transactions": { transaction: row("t-new", "Cafe", ["Goa"]) } });
  renderPage("/", <><SessionSync /><QuickAddDialog open onOpenChange={() => undefined} /></>);
  fireEvent.change(await screen.findByRole("textbox", { name: "Amount" }), { target: { value: "120" } });
  await within(screen.getByRole("dialog")).findByText("HDFC Savings");
  fireEvent.change(screen.getByLabelText("Tags", { selector: "input" }), { target: { value: "Goa" } });
  fireEvent.submit(screen.getByRole("dialog").querySelector("form")!);
  await waitFor(() => expect(bodies(calls, "POST", "/api/v1/transactions")).toMatchObject([{ amountCents: -120_00, tags: ["Goa"] }]));
});
