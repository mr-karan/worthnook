/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { SessionSync } from "@/hooks/useSession";
import { authStatus, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { AccountsPage } from "./AccountsPage";
import { WeeklyBalanceCheck } from "./accounts/WeeklyBalanceCheck";

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); window.localStorage.clear(); vi.unstubAllGlobals(); });

const bank = bootstrap.accounts[0]!;
const card = bootstrap.accounts[1]!;
const income = {
  name: "Payday", id: "pay", amountCents: 30_000_00, accountId: bank.id, accountName: bank.name,
  nextDueDate: "2026-12-11", cadence: "monthly", active: true, autopay: false,
};
const cashFlow = {
  today: bootstrap.today, through: "2027-01-05", accounts: [bank, card],
  events: [
    { ...income, kind: "income", date: income.nextDueDate, projectedBalanceCents: 70_000_00, withoutIncomeCents: 40_000_00 },
    { name: "Rent", id: "rent", accountId: bank.id, kind: "bill", date: "2026-12-12", amountCents: -50_000_00, projectedBalanceCents: 20_000_00, withoutIncomeCents: -10_000_00 },
    { name: "Gym", id: "gym", accountId: card.id, kind: "bill", date: "2026-12-13", amountCents: -2_000_00, projectedBalanceCents: -5_000_00, withoutIncomeCents: -5_000_00 },
  ],
};
const review = {
  accountId: bank.id, today: bootstrap.today, balanceCents: 39_660_00, clearedBalanceCents: 40_000_00, revision: "abcdef",
  entries: [{ id: "purchase", date: bootstrap.today, name: "Lunch", amountCents: -34000, cleared: false }],
};
function serve(extra: Record<string, unknown> = {}) {
  return mockServer({
    "GET /api/v1/bootstrap": { ...bootstrap, bills: { ...bootstrap.bills, otherBills: [income] } },
    "GET /api/v1/cash-flow": cashFlow,
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "GET /api/v1/transactions/search": { totals: [] },
    "GET /api/v1/accounts/a-hdfc/reconcile": review,
    ...extra,
  });
}

test("calendar toggles deposits without a write, filters accounts and extends past month end", async () => {
  const calls = serve();
  renderPage("/accounts", <AccountsPage />, "/accounts?view=calendar");
  expect(await screen.findByText(/HDFC Savings could fall below zero/)).toBeTruthy();
  expect(screen.getByText("After · ₹5,000 owed")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Expected income"), { target: { value: "all" } });
  await screen.findByText("After · ₹20,000");
  expect(screen.queryByText(/could fall below zero/)).toBeNull();
  fireEvent.change(screen.getByLabelText("Account"), { target: { value: card.id } });
  expect(screen.queryByText("Rent")).toBeNull();
  expect(screen.queryByLabelText("Expected income")).toBeNull();
  fireEvent.change(screen.getByLabelText("Time period"), { target: { value: "90" } });
  await waitFor(() => expect(calls.some(c => c.path.endsWith("through=2027-03-06"))).toBe(true));
  expect(calls.every(c => c.method === "GET")).toBe(true);
});

test("skipping one payday keeps the other deposit in the calendar", async () => {
  const first = { ...cashFlow.events[0], incomeKey: "pay:2026-12-11" };
  const second = { ...first, date: "2026-12-18", incomeKey: "pay:2026-12-18" };
  const calls = serve({ "GET /api/v1/cash-flow": ({ path }: { path: string }) => ({
    ...cashFlow, events: [first, { ...second, skipped: path.endsWith("skipIncome=pay%3A2026-12-18") }],
  }) });
  renderPage("/accounts", <AccountsPage />, "/accounts?view=calendar");
  fireEvent.change(await screen.findByLabelText("Expected income"), { target: { value: second.incomeKey } });
  await waitFor(() => expect(screen.getAllByText("Excluded")).toHaveLength(1));
  expect(screen.getByText("After · ₹70,000")).toBeTruthy();
  expect(calls.every(c => c.method === "GET")).toBe(true);
});

test("creating or editing an expected deposit keeps its sign and never books a transaction", async () => {
  const calls = serve({ "POST /api/v1/bills": { bill: income }, "PATCH /api/v1/bills/pay": { bill: income } });
  renderPage("/accounts", <AccountsPage />, "/accounts?view=calendar&accountId=a-hdfc");
  await screen.findByRole("button", { name: "Payday" });
  fireEvent.click(screen.getByRole("button", { name: "Schedule income" }));
  const form = within(await screen.findByRole("dialog"));
  fireEvent.change(form.getByLabelText("Name"), { target: { value: "Bonus" } });
  fireEvent.change(form.getByLabelText("Amount"), { target: { value: "3000" } });
  fireEvent.click(form.getByRole("button", { name: "Schedule income" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Schedule income" })).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Payday" }));
  fireEvent.click(within(await screen.findByRole("dialog", { name: "Edit Payday" })).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.filter(c => c.method !== "GET")).toMatchObject([
    { method: "POST", path: "/api/v1/bills", body: { amountCents: 300000, name: "Bonus", accountId: bank.id } },
    { method: "PATCH", path: "/api/v1/bills/pay", body: { amountCents: income.amountCents } },
  ]));
});

test("explicit statement match sends only reviewed changes, and stale selections are discarded", async () => {
  let revision = "old";
  const calls = serve({
    "GET /api/v1/accounts/a-hdfc/reconcile": () => ({ ...review, revision, entries: [
      { id: "refund", date: bootstrap.today, name: "Refund", amountCents: 34000, cleared: false },
      ...review.entries,
    ] }),
    "POST /api/v1/accounts/a-hdfc/reconcile": () => {
      if (revision === "new") return { changed: 1 };
      revision = "new";
      return new Response(JSON.stringify({ error: "Account changed", code: "stale_review" }), { status: 409 });
    },
  });
  renderPage("/accounts", <AccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Check balance of HDFC Savings" }));
  fireEvent.change(await screen.findByLabelText("Statement balance (₹)"), { target: { value: "39660" } });
  expect(screen.getByText(/Matches difference/)).toBeTruthy();
  expect(screen.getByText(/^Worthnook shows ₹340 more than your statement\. Look for a payment/)).toBeTruthy();
  expect(screen.getAllByRole("listitem")[0]?.textContent).toContain("Lunch");
  expect(screen.queryByRole("button", { name: "Confirm match" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: /Lunch/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm match" }));
  fireEvent.click(await screen.findByRole("button", { name: "Refresh entries" }));
  expect(window.localStorage.length).toBe(0);
  await waitFor(() => expect((screen.getByRole("checkbox", { name: /Lunch/ }) as HTMLInputElement).checked).toBe(false));
  fireEvent.click(screen.getByRole("checkbox", { name: /Lunch/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm match" }));
  expect(await screen.findByText("HDFC Savings matches your statement")).toBeTruthy();
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual(["old", "new"].map(revision =>
    ({ revision, statementBalanceCents: 3966000, transactionIds: ["purchase"] })));
});

test("weekly check uses today's posted balance, then moves to the next account only after success", async () => {
  const calls = serve({
    "GET /api/v1/accounts/a-hdfc/reconcile": { ...review, clearedBalanceCents: 4200000 },
    "POST /api/v1/accounts/a-hdfc/reconcile": { changed: 0 },
    "GET /api/v1/accounts/a-card/reconcile": { ...review, accountId: card.id, clearedBalanceCents: -300000, balanceCents: -300000, entries: [] },
  });
  renderPage("/accounts", <AccountsPage />);
  const name = "Does your bank show ₹42,000.00 for HDFC Savings? 1 pending entry is not counted. With it: ₹39,660.00.";
  const check = await screen.findByRole("link", { name });
  expect(check.getAttribute("href")).toBe("/accounts?reconcile=a-hdfc");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(calls.some(c => c.path.includes("a-card"))).toBe(false);
  fireEvent.click(check);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(window.localStorage.length).toBe(0);
  fireEvent.click(await screen.findByRole("link", { name }));
  fireEvent.change(await screen.findByLabelText("Statement balance (₹)"), { target: { value: "42000" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm match" }));
  await screen.findByRole("link", { name: "Does your bank show ₹3,000.00 owed for Amex?" });
  expect(Object.entries(window.localStorage)).toEqual([["worthnook_checked_a-hdfc", bootstrap.today]]);
});

test("the reminder returns on day seven, skips cash and archives, and hides a stale figure", async () => {
  window.localStorage.setItem("worthnook_checked_a-hdfc", "2026-11-30");
  const calls = serve({ "GET /api/v1/accounts/a-hdfc/reconcile": { ...review, today: "2026-12-05" } });
  const data = { ...bootstrap, accounts: [{ ...bank, id: "cash", kind: "cash" as const }, { ...card, archived: true }, bank] };
  const page = renderPage("/", <WeeklyBalanceCheck data={data} />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(calls.some(c => c.path.endsWith("/reconcile"))).toBe(false);
  page.unmount();
  renderPage("/", <WeeklyBalanceCheck data={{ ...data, today: "2026-12-07" }} />);
  expect(await screen.findByRole("link", { name: "Compare HDFC Savings with your bank statement", busy: false })).toBeTruthy();
  expect(calls.filter(c => c.path.endsWith("/reconcile")).map(c => c.path)).toEqual(["/api/v1/accounts/a-hdfc/reconcile"]);
});

test("on narrow screens a card's positive amount owed confirms the signed bank balance", async () => {
  stubMatchMedia(() => true);
  const calls = serve({
    "GET /api/v1/accounts/a-card/reconcile": { ...review, accountId: card.id, entries: [], clearedBalanceCents: -300000, balanceCents: -300000 },
    "POST /api/v1/accounts/a-card/reconcile": { changed: 0 },
  });
  renderPage("/accounts", <AccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Check balance of Amex" }));
  fireEvent.change(await screen.findByLabelText("Statement balance (₹)"), { target: { value: "3000" } });
  expect(screen.getByText("Balances match")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Confirm match" }));
  await waitFor(() => expect(calls.find(c => c.method === "POST")?.body).toEqual({
    revision: review.revision, statementBalanceCents: -300000, transactionIds: [],
  }));
});

test("live ledger changes refresh a visible statement without interrupting typing", async () => {
  const streams: Stream[] = [];
  class Stream extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    closed = false;
    readonly url: string;
    constructor(url: string) { super(); this.url = url; streams.push(this); }
    close() { this.closed = true; }
  }
  vi.stubGlobal("EventSource", Stream);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let name = "Lunch";
  let loggedIn = true;
  const path = "/api/v1/accounts/a-hdfc/reconcile";
  const calls = serve({
    "GET /api/v1/auth/status": () => ({ ...authStatus, loggedIn }),
    ["GET " + path]: () => ({ ...review, entries: [{ ...review.entries[0], name }] }),
  });
  renderPage("/accounts", <><SessionSync /><AccountsPage /></>);
  fireEvent.click(await screen.findByRole("button", { name: "Check balance of HDFC Savings" }));
  const input = await screen.findByLabelText<HTMLInputElement>("Statement balance (₹)");
  input.focus();
  fireEvent.change(input, { target: { value: "123." } });
  expect(streams.map(s => s.url)).toEqual(["/api/v1/events"]);
  const initialReads = calls.filter(c => c.path === path).length;
  const first = streams[0]!;
  first.dispatchEvent(new Event("ready"));
  name = "Breakfast";
  for (let i = 0; i < 10; i++) first.dispatchEvent(new Event("ledger"));
  await screen.findByText(name);
  expect(calls.filter(c => c.path === path)).toHaveLength(initialReads + 1);
  name = "Dinner";
  first.dispatchEvent(new Event("ready"));
  await screen.findByText(name);
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(first.closed).toBe(true);
  name = "Supper";
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  streams[1]!.dispatchEvent(new Event("ready"));
  await screen.findByText(name);
  expect(calls.filter(c => c.path === path)).toHaveLength(initialReads + 3);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("123.");
  vi.useFakeTimers();
  try {
    streams[1]!.readyState = Stream.CLOSED;
    streams[1]!.dispatchEvent(new Event("error"));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(streams).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(streams).toHaveLength(3);
    name = "After restart";
    streams[2]!.dispatchEvent(new Event("ready"));
    await vi.advanceTimersByTimeAsync(200);
  } finally {
    vi.useRealTimers();
  }
  await screen.findByText(name);
  expect(input.value).toBe("123.");
  streams[2]!.dispatchEvent(new Event("error"));
  loggedIn = false;
  window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  await waitFor(() => expect(streams[2]!.closed).toBe(true));
  document.dispatchEvent(new Event("visibilitychange"));
  expect(streams).toHaveLength(3);
  hidden.mockRestore();
});

test("on narrow screens every balance shows paise when one of them has paise", async () => {
  stubMatchMedia(() => true);
  const accounts = [{ ...bank, balanceCents: 40_000_00 }, { ...bank, id: "a-cash", name: "Cash", kind: "cash", balanceCents: 1_234_50 }];
  serve({ "GET /api/v1/bootstrap": { ...bootstrap, accounts }, "GET /api/v1/accounts": { accounts } });
  const { container } = renderPage("/accounts", <AccountsPage />);
  await screen.findByRole("button", { name: "Check balance of Cash" });
  expect([...container.querySelectorAll("[data-slot=account-balance]")].map(node => node.textContent)).toEqual(["₹40,000.00", "₹1,234.50"]);
});

test("an overdrawn statement matches after a posted row is unchecked", async () => {
  const calls = serve({
    "GET /api/v1/accounts/a-hdfc/reconcile": { ...review, clearedBalanceCents: -500_00, entries: [{ ...review.entries[0], cleared: true }] },
    "POST /api/v1/accounts/a-hdfc/reconcile": { changed: 1 },
  });
  renderPage("/accounts", <AccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Check balance of HDFC Savings" }));
  fireEvent.change(await screen.findByLabelText("Statement balance (₹)"), { target: { value: "160" } });
  fireEvent.change(screen.getByLabelText("Balance sign"), { target: { value: "-" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /Lunch/ }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm match" }));
  await waitFor(() => expect(calls.find(c => c.method === "POST")?.body).toMatchObject({ statementBalanceCents: -160_00, transactionIds: ["purchase"] }));
});

test.each([-3_000_00, 500_00])("renaming a card keeps its opening balance of %i", async (openingBalanceCents) => {
  const accounts = [bank, { ...card, openingBalanceCents }];
  const calls = serve({
    "GET /api/v1/bootstrap": { ...bootstrap, accounts }, "GET /api/v1/accounts": { accounts }, "PATCH /api/v1/accounts/a-card": { account: card },
  });
  renderPage("/accounts", <AccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit Amex" }));
  fireEvent.change(await screen.findByLabelText("Account name"), { target: { value: "Platinum" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find(c => c.method === "PATCH")?.body).toMatchObject({ name: "Platinum", openingBalanceCents }));
});

test("a new account, and one nothing has touched, is not asked about", async () => {
  const calls = serve();
  const today = "2026-12-07";
  const created = { ...bank, balanceCents: 1_00, openingBalanceCents: 0, createdAt: Date.parse("2026-12-04T12:00:00Z") };
  const untouched = { ...card, balanceCents: -3_000_00, openingBalanceCents: -3_000_00 };
  const page = renderPage("/", <WeeklyBalanceCheck data={{ ...bootstrap, today, accounts: [created, untouched] }} />);
  expect(screen.queryByRole("link")).toBeNull();
  page.unmount();
  renderPage("/", <WeeklyBalanceCheck data={{ ...bootstrap, today: "2026-12-12", accounts: [created, untouched] }} />);
  expect(await screen.findByRole("link", { name: "Compare HDFC Savings with your bank statement" })).toBeTruthy();
  expect(calls.some(c => c.path.includes("a-card"))).toBe(false);
});

test("the calendar names an account already below zero, with no bills at all", async () => {
  serve({ "GET /api/v1/cash-flow": { ...cashFlow, accounts: [{ ...bank, balanceCents: -725_00 }, card], events: [] } });
  renderPage("/accounts", <AccountsPage />, "/accounts?view=calendar");
  expect(await screen.findByText("HDFC Savings is ₹725 below zero now")).toBeTruthy();
});

test("a second click adds the account once, and a retry sends the same id", async () => {
  let fail = true;
  const calls = serve({ "POST /api/v1/accounts": () => fail ? new Response("{}", { status: 502 }) : { account: bank } });
  renderPage("/accounts", <AccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Add account" }));
  fireEvent.change(await screen.findByLabelText("Account name"), { target: { value: "Bank" } });
  const form = screen.getByRole("dialog").querySelector("form")!;
  fireEvent.submit(form);
  const posts = () => calls.filter(c => c.method === "POST").map(c => (c.body as { id: string }).id);
  await screen.findByRole("alert");
  fail = false;
  await waitFor(() => { fireEvent.submit(form); expect(posts().length).toBe(2); });
  fireEvent.submit(form);
  await screen.findByText("Bank added");
  expect(posts()).toEqual([posts()[0], posts()[0]]);
  expect(posts()[0]).toMatch(/^[0-9a-f-]{36}$/);
});

test("cash has no last digits to ask for", async () => {
  const accounts = [{ ...bank, id: "a-cash", name: "Wallet", kind: "cash", last4: "1234" }, bank];
  const calls = serve({ "GET /api/v1/accounts": { accounts }, "PATCH /api/v1/accounts/a-cash": { account: bank } });
  renderPage("/accounts", <AccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit HDFC Savings" }));
  expect(await screen.findByLabelText("Last 4 digits of the account number (optional)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Edit Wallet" }));
  await screen.findByRole("dialog", { name: "Edit Wallet" });
  expect(screen.queryByLabelText(/Last 4 digits/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(calls.find(c => c.method === "PATCH")?.body).toMatchObject({ last4: null }));
});

test("a balance that will not match can be recorded as one adjustment, which Undo takes back", async () => {
  const calls = serve({
    "GET /api/v1/auth/status": authStatus,
    "POST /api/v1/accounts/a-hdfc/reconcile": { changed: 1, changeId: 12 },
    "POST /api/v1/changes/undo": { id: 13 },
  });
  renderPage("/accounts", <AccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Check balance of HDFC Savings" }));
  fireEvent.change(await screen.findByLabelText("Statement balance (₹)"), { target: { value: "39500" } });
  fireEvent.click(screen.getByRole("button", { name: "Record -₹500 adjustment" }));
  expect(await screen.findByText("HDFC Savings matches your statement")).toBeTruthy();
  expect(calls.filter(c => c.method === "POST").map(c => c.body)).toEqual([
    { revision: "abcdef", statementBalanceCents: 39_500_00, transactionIds: [], adjustmentCents: -500_00 },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: /^Undo/ }));
  await waitFor(() => expect(calls.find(c => c.path === "/api/v1/changes/undo")?.body).toEqual({ id: 12 }));
});

test("an account with entries dated later shows today's balance and what they bring it to", async () => {
  serve({ "GET /api/v1/accounts": { accounts: [{ ...bank, futureCount: 2, upcomingBalanceCents: 15_000_00 }, card] } });
  renderPage("/accounts", <AccountsPage />);
  expect(await screen.findByText("₹15,000 after 2 future entries")).toBeTruthy();
  expect(screen.getAllByText("₹40,000").length).toBeGreaterThan(0);
});
