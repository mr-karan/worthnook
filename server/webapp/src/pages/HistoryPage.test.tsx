/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Change } from "@/api/changes";
import { authStatus, bootstrap, type Call, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { HistoryPage } from "./HistoryPage";
import { changeLines, operationText } from "./history/changeText";

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const change = (fields: Partial<Change> & { id: number }): Change => ({
  at: Date.UTC(2026, 11, 5, 9), actor: "Karan", operation: "create_transaction", undoes: null, undone: false, rowCounts: { transactions: 1 },
  rows: [{ table: "transactions", key: { id: "t" }, name: "Swiggy", before: null, after: { amountCents: -450_00, date: "2026-12-05", categoryId: "c-food", accountId: "a-hdfc" } }],
  ...fields,
});
const serve = (extra: Record<string, unknown>) => mockServer({
  "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap, "GET /api/v1/accounts": { accounts: bootstrap.accounts }, ...extra,
});

test("each change says who, what and when, and undoing one marks it", async () => {
  let undone = false;
  const calls = serve({
    "GET /api/v1/changes": () => ({ changes: [change({ id: 2, actor: "Claude", undone }), change({ id: 1, operation: "delete_transaction", undone: true })] }),
    "POST /api/v1/changes/undo": () => { undone = true; return { id: 3 }; },
  });
  renderPage("/history", <HistoryPage />);
  const [first, second] = await screen.findAllByRole("listitem");
  await waitFor(() => expect(first!.textContent).toContain("Swiggy · -\u2060₹450.00 · 5 Dec 2026 · Dining out · HDFC Savings"));
  expect(within(first!).getByRole("heading", { name: "Create transaction" })).toBeTruthy();
  expect(within(first!).getByText(/^Claude · /)).toBeTruthy();
  expect(within(second!).getByText("Undone")).toBeTruthy();
  expect(within(second!).queryByRole("button")).toBeNull();

  fireEvent.click(within(first!).getByRole("button", { name: /^Undo: Create transaction: Swiggy/ }));
  await waitFor(() => expect(within(first!).getByText("Undone")).toBeTruthy());
  expect(calls.find((call) => call.method === "POST")?.body).toEqual({ id: 2 });
  // The button is gone, so the keyboard stays on the row.
  expect(first!.contains(document.activeElement)).toBe(true);
});

test("a refused undo stays on its row and links to what is in the way", async () => {
  serve({
    "GET /api/v1/changes": { changes: [change({ id: 2 }), change({ id: 1 })] },
    "POST /api/v1/changes/undo": () => Response.json({ error: "You changed 1 entry since then. Undo those changes first.", code: "change_superseded", counts: { transactions: 1 },
      blockers: [{ table: "transactions", id: "t", date: "2026-12-05", payeeName: "Swiggy", amountCents: -500_00 }] }, { status: 409 }),
  });
  renderPage("/history", <HistoryPage />);
  const [first, second] = await screen.findAllByRole("listitem");
  fireEvent.click(within(second!).getByRole("button", { name: /^Undo/ }));
  expect((await within(second!).findByRole("alert")).textContent).toContain("You changed 1 entry since then. Undo those changes first.");
  expect(within(second!).getByRole("link", { name: /Swiggy/ }).getAttribute("href")).toContain("transaction=t");
  expect(within(first!).queryByRole("alert")).toBeNull();
});

test("older changes load a page at a time", async () => {
  const all = Array.from({ length: 31 }, (_, i) => change({ id: 31 - i }));
  serve({ "GET /api/v1/changes": ({ path }: Call) => {
    const before = Number(new URL(path, "https://worthnook.test").searchParams.get("before") ?? Infinity);
    return { changes: all.filter(({ id }) => id < before).slice(0, 30) };
  } });
  renderPage("/history", <HistoryPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Show older" }));
  await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(31));
  expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
});

test("a change is described by names and amounts, never by IDs", () => {
  const names = { categories: new Map([["c", "Food"]]), accounts: new Map([["a", "Bank"]]) };
  const lines = (operation: string, rows: Change["rows"], rowCounts: Change["rowCounts"]) => changeLines({ operation, rows, rowCounts }, names);
  expect(lines("update_transaction", [
    { table: "transactions", key: { id: "t" }, name: "Grocer", before: { categoryId: null, amountCents: -100, tags: "[]", cleared: 0 }, after: { categoryId: "c", amountCents: -200, tags: "[\"Goa\"]", cleared: 1 } },
    { table: "payee_categories", key: { normalizedPayee: "grocer" }, before: null, after: { categoryId: "c" } },
  ], { transactions: 1, payee_categories: 1 })).toEqual(["Grocer: Amount -₹1.00 → -₹2.00, Category Uncategorised → Food, Tags none → Goa, Cleared no → yes"]);
  expect(lines("assign_budget", [{ table: "budgets", key: { categoryId: "c", month: "2026-12" }, before: { assignedCents: 0 }, after: { assignedCents: 5_00 } }], { budgets: 1 }))
    .toEqual(["Food (December 2026): Assigned ₹0.00 → ₹5.00"]);
  expect(lines("undo_change", [{ table: "transactions", key: { id: "t" }, before: { amountCents: -100, accountId: "gone", categoryId: "gone" }, after: null }], { transactions: 1_201 }))
    .toEqual(["Deleted Transaction · -₹1.00 · another category · another account", "and 1,200 more"]);
  // A newer version's rows, and an edit to something with no label here, still say something.
  expect(lines("newer", [{ table: "not_here_yet", key: {}, before: null, after: { id: "x" } }], { not_here_yet: 1 })).toEqual(["Added Item"]);
  expect(lines("update_category", [{ table: "categories", key: { id: "c" }, name: "Food", before: { icon: "a" }, after: { icon: "b" } }], { categories: 1 })).toEqual(["Food: updated"]);
  expect([null, "newer_thing", "make_changes"].map(operationText)).toEqual(["Change", "Newer thing", "Several changes together"]);
});

test("an edit names the entry by its amount, and a deleted category keeps its name", async () => {
  const names = { categories: new Map<string, string>(), accounts: new Map<string, string>() };
  const edit = (before: object, after: object) => changeLines({ operation: "update_transaction", rowCounts: { transactions: 1 },
    rows: [{ table: "transactions", key: { id: "t" }, name: "Swiggy", amountCents: -500_00, before, after } as Change["rows"][number]] }, names);
  expect(edit({ cleared: 0 }, { cleared: 1 })).toEqual(["Swiggy (-₹500.00): Cleared no → yes"]);
  expect(edit({ amountCents: -400_00 }, { amountCents: -500_00 })).toEqual(["Swiggy: Amount -₹400.00 → -₹500.00"]);

  serve({ "GET /api/v1/changes": { changes: [
    change({ id: 2, operation: "delete_category", rowCounts: { categories: 1 }, rows: [{ table: "categories", key: { id: "c-old" }, name: "Pets", before: { groupId: "g-bills" }, after: null }] }),
    change({ id: 1, rows: [{ table: "transactions", key: { id: "t" }, name: "Vet", before: null, after: { amountCents: -900_00, categoryId: "c-old" } }] }),
  ] } });
  renderPage("/history", <HistoryPage />);
  expect(await screen.findByText(/^Vet · .* · Pets$/)).toBeTruthy();
});
