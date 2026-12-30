/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Bill, BillsSummary, Transaction } from "@/lib/types";
import { authStatus, bills, bootstrap, deferred, mockServer, plan, renderPage, stubMatchMedia } from "@/test/harness";
import { BillsPage } from "./BillsPage";
import { BudgetPage } from "./BudgetPage";
import { LoginPage } from "./LoginPage";
import { SettingsPage } from "./SettingsPage";
import { SetupPage } from "./SetupPage";
import { TransactionsPage } from "./TransactionsPage";

vi.mock("@simplewebauthn/browser", () => ({ browserSupportsWebAuthn: () => false }));

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const serve = (extra: Record<string, unknown> = {}) => mockServer({
  "GET /api/v1/auth/status": authStatus,
  "GET /api/v1/bootstrap": bootstrap,
  "GET /api/v1/accounts": { accounts: bootstrap.accounts },
  "GET /api/v1/payees": { payees: [] },
  "GET /api/v1/budget/plan": plan,
  "GET /api/v1/budget/auto-assign": { strategies: [] },
  ...extra,
});

/** What a keyboard does. fireEvent.click alone moves no focus. */
function press(element: HTMLElement) {
  act(() => element.focus());
  expect(document.activeElement).toBe(element);
  fireEvent.click(element);
}
const button = (name: string | RegExp) => screen.findByRole("button", { name });
const focused = () => document.activeElement!;

// Bills

const bill = (id: string, name: string): Bill => ({
  id, name, payeeName: name, accountId: "a-hdfc", categoryId: null, amountCents: -1_000_00, cadence: "monthly", nextDueDate: "2026-12-20", endDate: null,
  anchorDay: 20, autopay: false, remindDaysBefore: 2, active: true, notes: null, createdAt: 0, updatedAt: 0, accountName: "HDFC Savings", categoryName: null,
});
const due = (id: string, name: string) => ({
  bill: bill(id, name), dueDate: "2026-12-20", canMarkPaid: true, daysUntilDue: 14, status: "upcoming" as const, amountCents: 1_000_00,
  envelopeAvailableCents: null, categoryName: null, accountName: "HDFC Savings", covered: false, shortCents: 0,
});
const three = [due("b-1", "Gym"), due("b-2", "Phone"), due("b-3", "Water")];
const billsLedger = (left: { rows: typeof three }) => () => ({ ...bootstrap, bills: { ...bills, upcoming: left.rows } satisfies BillsSummary });

test("Mark paid keeps the keyboard on its button, then moves to the next bill, and Undo goes back there", async () => {
  const left = { rows: three };
  const paid = deferred<unknown>();
  const calls = serve({
    "GET /api/v1/bootstrap": billsLedger(left),
    "POST /api/v1/bills/b-2/mark-paid": () => paid.promise,
    "POST /api/v1/changes/undo": () => { left.rows = three; return {}; },
  });
  renderPage("/bills", <BillsPage />);
  const mark = await button("Mark Phone paid");
  press(mark);
  await waitFor(() => expect(mark.getAttribute("aria-disabled")).toBe("true"));
  expect(mark).toHaveProperty("disabled", false);
  fireEvent.click(mark);
  expect(calls.filter((call) => call.path.endsWith("mark-paid"))).toHaveLength(1);

  left.rows = [three[0]!, three[2]!];
  paid.resolve({ bill: three[1]!.bill, transaction: { id: "t" }, changeId: 7 });
  await waitFor(() => expect(focused().getAttribute("aria-label")).toBe("Edit Water"));
  press(await button("Undo"));
  await screen.findByText("Undid: Phone paid");
  expect(focused().getAttribute("aria-label")).toBe("Edit Water");
});

test("deleting the last bill in a list moves to the one before it", async () => {
  const left = { rows: three };
  serve({
    "GET /api/v1/bootstrap": billsLedger(left),
    "DELETE /api/v1/bills/b-3": () => { left.rows = three.slice(0, 2); return {}; },
  });
  renderPage("/bills", <BillsPage />);
  press(await button("Edit Water"));
  press(await button("Delete"));
  press(await button("Delete bill"));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Edit Water" })).toBeNull());
  await waitFor(() => expect(focused().getAttribute("aria-label")).toBe("Edit Phone"));
});

test("Add bill goes to the first field with a problem", async () => {
  serve({ "GET /api/v1/bootstrap": billsLedger({ rows: three }) });
  renderPage("/bills", <BillsPage />);
  await button("Edit Gym");
  press(await button("Add bill"));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Rent" } });
  press(screen.getAllByRole("button", { name: "Add bill" }).at(-1)!);
  await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Amount")));
  expect(focused().getAttribute("aria-invalid")).toBe("true");
});

// Plan

const openRent = async () => press((await screen.findByText("Rent", { selector: "[data-slot=plan-category-name]" })).closest("button")!);

test("saving a target moves to its Edit button, and says so", async () => {
  const saved = structuredClone(plan);
  saved.groups[0]!.categories[0]!.target = { kind: "monthly", behavior: "set_aside", amountCents: 100_00, dueDay: null };
  let current = plan;
  serve({
    "GET /api/v1/bootstrap": () => ({ ...bootstrap, budget: current }),
    "PUT /api/v1/budget/targets/c-rent": () => (current = saved),
  });
  renderPage("/budget", <BudgetPage />);
  await openRent();
  press(await button("Create target"));
  await waitFor(() => expect(screen.getByRole("form", { name: "Edit target" }).contains(focused())).toBe(true));
  press(await button("Save"));
  expect(focused()).toBe(screen.getByLabelText(/^Amount/));
  fireEvent.change(focused(), { target: { value: "100" } });
  press(await button("Save"));
  await screen.findByText("Target saved.");
  await waitFor(() => expect(focused()).toBe(screen.getByRole("button", { name: "Edit" })));
});

test("deleting a category moves to the next one", async () => {
  let current = plan, categories = bootstrap.categories;
  serve({
    "GET /api/v1/bootstrap": () => ({ ...bootstrap, budget: current, categories }),
    "POST /api/v1/changes/preview": { before: plan, after: plan, rows: [], rowCounts: {} },
    "DELETE /api/v1/categories/c-rent": () => {
      current = { ...plan, groups: [{ ...plan.groups[0]!, categories: plan.groups[0]!.categories.slice(1) }] };
      categories = categories.slice(1);
      return { changeId: 3 };
    },
  });
  renderPage("/budget", <BudgetPage />);
  await openRent();
  press(await button("Rename, hide or delete Rent"));
  press(await button("Delete"));
  await waitFor(() => expect(document.querySelectorAll("[data-slot=plan-category-name]")).toHaveLength(1));
  await waitFor(() => expect(focused().textContent).toContain("Dining out"));
});

test("a wrong assigned amount marks its field", async () => {
  serve();
  renderPage("/budget", <BudgetPage />);
  press((await screen.findAllByRole("button", { name: /^Edit assigned amount for Rent/ }))[0]!);
  const input = screen.getByRole("textbox", { name: "Assigned to Rent" });
  fireEvent.change(input, { target: { value: "abc" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(input.getAttribute("aria-invalid")).toBe("true"));
  expect(focused()).toBe(input);
  expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBeTruthy();
});

// Activity

const row = (id: string, payeeName: string, cleared = true): Transaction => ({
  id, accountId: "a-hdfc", categoryId: null, payeeName, amountCents: -340_00, date: "2026-12-05", occurredAt: null,
  notes: null, cleared, origin: "manual", transferAccountId: null, transferGroupId: null, recurrenceId: null, tags: [], createdAt: 1, updatedAt: 1,
});
const search = (list: { rows: Transaction[] }) => () => ({ transactions: list.rows, nextCursor: null, totals: {
  incomeCents: 0, spendingCents: 340_00, refundsCents: 0, incomeAfterSpendingCents: -340_00, inflowCents: 0, outflowCents: -340_00, netCents: -340_00,
  metricCents: null, entryCount: list.rows.length, uncategorizedCount: 1, groupNets: [], monthNets: [] } });
const opener = (payee: string) => waitFor(() => {
  const found = [...document.querySelectorAll<HTMLElement>("[data-row-open]")].find((element) => element.textContent === payee);
  if (!found) throw new Error(`${payee} is not listed`);
  return found;
});

test("deleting a transaction moves to the next one, every time", async () => {
  const list = { rows: [row("t-1", "Swiggy"), row("t-2", "Uber"), row("t-3", "Ola")] };
  serve({
    "GET /api/v1/transactions/search": search(list),
    "DELETE /api/v1/transactions/t-2": () => { list.rows = [list.rows[0]!, list.rows[2]!]; return { changeId: 4 }; },
  });
  renderPage("/transactions", <TransactionsPage />);
  press(await opener("Uber"));
  press(await button("Delete"));
  press((await screen.findAllByRole("button", { name: "Delete" })).at(-1)!);
  await waitFor(() => expect(document.querySelectorAll("[data-row-open]")).toHaveLength(2));
  await waitFor(() => expect(focused().textContent).toBe("Ola"));
});

test("Mark cleared keeps the keyboard in its row", async () => {
  const list = { rows: [row("t-1", "Swiggy"), row("t-2", "Uber", false)] };
  const cleared = deferred<unknown>();
  const calls = serve({ "GET /api/v1/transactions/search": search(list), "PATCH /api/v1/transactions/t-2": () => cleared.promise });
  renderPage("/transactions", <TransactionsPage />);
  await opener("Uber");
  const mark = document.querySelector<HTMLElement>("[data-row-state=pending]")!;
  press(mark);
  await waitFor(() => expect(mark.getAttribute("aria-disabled")).toBe("true"));
  fireEvent.click(mark);
  expect(focused()).toBe(mark);
  expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(1);
  list.rows = [list.rows[0]!, row("t-2", "Uber")];
  cleared.resolve({ transaction: list.rows[1] });
  await waitFor(() => expect(focused().textContent).toBe("Uber"));
});

test("arrow keys read the periods, and Enter chooses one", async () => {
  const calls = serve({ "GET /api/v1/transactions/search": search({ rows: [row("t-1", "Swiggy")] }), "GET /api/v1/month": plan.period });
  renderPage("/transactions", <TransactionsPage />);
  press(await button("Period: This month"));
  const radio = (name: string) => screen.getByRole("radio", { name });
  await waitFor(() => expect(focused()).toBe(radio("This month")));
  fireEvent.keyDown(focused(), { key: "ArrowDown" });
  await waitFor(() => expect(focused()).toBe(radio("Last month")));
  expect(radio("Last month").getAttribute("aria-checked")).toBe("true");
  fireEvent.keyDown(focused(), { key: "ArrowDown" });
  await waitFor(() => expect(focused()).not.toBe(radio("Last month")));
  const chosen = focused().closest("label")!.textContent!;
  expect(screen.getByText("This month", { selector: "[aria-label^='Period:']" })).toBeTruthy();
  expect(calls.filter((call) => call.path.includes("/transactions/search"))).toHaveLength(1);
  fireEvent.keyDown(focused(), { key: "Enter" });
  await button(`Period: ${chosen}`);
});

test("Enter in the payee list takes the highlighted name, and never swaps a new one", async () => {
  const calls = serve({
    "GET /api/v1/transactions/search": search({ rows: [row("t-1", "Swiggy")] }),
    "GET /api/v1/payees": { payees: ["Biedronka", "Coca-Cola", "Lidl", "Lidl Plus", "Olive"].map((name) => ({ name })) },
  });
  renderPage("/transactions", <TransactionsPage />);
  press(await opener("Swiggy"));
  const payee = await screen.findByLabelText("Payee");
  // Base UI opens the list only for typing, which fireEvent cannot show.
  const type = (value: string) => act(() => {
    payee.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(payee, value);
    payee.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  });
  const highlighted = (name: string) => waitFor(() => expect(document.getElementById(payee.getAttribute("aria-activedescendant") ?? "")?.textContent).toBe(name));
  const enter = async (value: string) => {
    expect(fireEvent.keyDown(payee, { key: "Enter" })).toBe(false);
    await waitFor(() => expect(payee.getAttribute("aria-expanded")).toBe("false"));
    expect(payee).toHaveProperty("value", value);
  };
  type("Bied");
  await highlighted("Biedronka");
  await enter("Biedronka");
  // The next Enter belongs to the form.
  expect(fireEvent.keyDown(payee, { key: "Enter" })).toBe(true);

  type("Ol");
  await highlighted("Olive");
  type("Ola");
  await highlighted("Ola");
  await screen.findByRole("option", { name: "Coca-Cola" });
  await enter("Ola");

  type("Lid");
  await highlighted("Lidl");
  type("Lidl");
  await screen.findByRole("option", { name: "Lidl Plus" });
  await highlighted("Lidl");
  await enter("Lidl");
  expect(calls.some((call) => call.method === "PATCH")).toBe(false);
});

// Settings, setup, login

test("deleting and renaming a tag keeps the keyboard in the list", async () => {
  let tags = [{ name: "goa", count: 1 }, { name: "home", count: 2 }, { name: "work", count: 3 }];
  serve({
    "GET /api/v1/tags": () => ({ tags }),
    "DELETE /api/v1/tags": () => { tags = tags.filter((tag) => tag.name !== "home"); return { changeId: 5, changedCount: 2 }; },
    "PATCH /api/v1/tags": () => { tags = [{ name: "trip", count: 1 }, ...tags.slice(1)]; return { changeId: 6, tag: "trip", changedCount: 1 }; },
  });
  renderPage("/settings", <SettingsPage />);
  press(await button("Delete home"));
  await waitFor(() => expect(focused().getAttribute("aria-label")).toBe("Rename work"));
  press(await button("Rename goa"));
  const name = screen.getByLabelText("New name for goa");
  fireEvent.change(name, { target: { value: "trip" } });
  fireEvent.submit(name.closest("form")!);
  await button("Rename trip");
  await waitFor(() => expect(focused().getAttribute("aria-label")).toBe("Rename trip"));
});

test("setup goes to the first field with a problem, then to the recovery codes", async () => {
  serve({
    "GET /api/v1/auth/status": { ...authStatus, setupRequired: true, loggedIn: false, owner: undefined },
    "POST /api/v1/auth/setup": { user: { id: "u", username: "sam", name: "Sam", role: "owner" }, recoveryCodes: ["ABCD-EFGH-JKLM-XYZ2"] },
    "PATCH /api/v1/settings": {},
  });
  renderPage("/setup", <SetupPage />);
  fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "sam" } });
  press(await button("Create login"));
  await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Display name")));
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Sam" } });
  for (const label of ["Password", "Confirm password"]) fireEvent.change(screen.getByLabelText(label), { target: { value: "long enough" } });
  press(await button("Create login"));
  await waitFor(() => expect(focused()).toBe(screen.getByRole("heading", { name: "Save your recovery codes" })));
});

test("a wrong password goes back to the password", async () => {
  serve({
    "GET /api/v1/auth/status": { ...authStatus, loggedIn: false },
    "POST /api/v1/auth/login": () => new Response(JSON.stringify({ error: "Wrong username or password." }), { status: 401 }),
  });
  renderPage("/login", <LoginPage />);
  press(await button("Log in"));
  await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Username")));
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "sam" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
  press(await button("Log in"));
  await waitFor(() => expect(focused()).toBe(screen.getByLabelText("Password")));
});
