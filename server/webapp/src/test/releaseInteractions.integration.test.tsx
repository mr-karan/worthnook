/** @vitest-environment jsdom */
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { defaultScheduler, notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { ReactNode } from "react";

let useSession: typeof import("@/hooks/useSession")["useSession"];
let SessionProvider: typeof import("@/hooks/useSession")["SessionProvider"];
let QuickAddDialog: typeof import("@/components/shell/QuickAddDialog")["QuickAddDialog"];
let ReconcileDialog: typeof import("@/pages/accounts/ReconcileDialog")["ReconcileDialog"];
let UnreadCapturesLine: typeof import("@/pages/transactions/UnreadCaptures")["UnreadCapturesLine"];
let AccountsPage: typeof import("@/pages/AccountsPage")["AccountsPage"];
let BudgetPage: typeof import("@/pages/BudgetPage")["BudgetPage"];
let TransactionsPage: typeof import("@/pages/TransactionsPage")["TransactionsPage"];
let TransactionDetailDialog: typeof import("@/pages/transactions/TransactionDetailDialog")["TransactionDetailDialog"];
let UndoProvider: typeof import("@/undo/UndoProvider")["UndoProvider"];
let Toaster: typeof import("@/components/ui/toast")["Toaster"];
let api: typeof import("@/lib/api")["api"];
let server: ChildProcess | undefined;
let origin = "";
let cookie = "";
let client: QueryClient;
let queryDefaults: ReturnType<QueryClient["getDefaultOptions"]>;
const networkFetch = globalThis.fetch;
let failure: ((path: string) => boolean) | null = null;
let pause: ((path: string) => boolean) | null = null;
let release: (() => void) | null = null;
let pausedResponses: Array<() => void> = [];
let delayed = false;
let rejectPaused = false;
const timeout = 30_000;

beforeAll(async () => {
  // Every wait here crosses a real server; the 1 s default fails on a busy machine.
  configure({ asyncUtilTimeout: 10_000 });
  notifyManager.setScheduler(queueMicrotask);
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: false, media: query, onchange: null,
    addListener: () => undefined, removeListener: () => undefined,
    addEventListener: () => undefined, removeEventListener: () => undefined, dispatchEvent: () => true,
  }));
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (failure?.(path)) return Response.json({ error: "Injected HTTP failure" }, { status: 503 });
    const headers = new Headers(init?.headers);
    headers.set("Origin", origin);
    if (cookie) headers.set("Cookie", cookie);
    const response = await networkFetch(new URL(path, origin), { ...init, headers });
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) cookie = cookies.map((value) => value.split(";")[0]).join("; ");
    if (pause?.(path)) {
      await new Promise<void>((resolve) => {
        pausedResponses.push(resolve);
        release = () => { for (const finish of pausedResponses) finish(); pausedResponses = []; };
        delayed = true;
      });
      if (rejectPaused) return Response.json({ error: "Old parse failed" }, { status: 503 });
    }
    return response;
  });
  ({ useSession, SessionProvider } = await import("@/hooks/useSession"));
  ({ QuickAddDialog } = await import("@/components/shell/QuickAddDialog"));
  ({ ReconcileDialog } = await import("@/pages/accounts/ReconcileDialog"));
  ({ UnreadCapturesLine } = await import("@/pages/transactions/UnreadCaptures"));
  ({ AccountsPage } = await import("@/pages/AccountsPage"));
  ({ BudgetPage } = await import("@/pages/BudgetPage"));
  ({ TransactionsPage } = await import("@/pages/TransactionsPage"));
  ({ TransactionDetailDialog } = await import("@/pages/transactions/TransactionDetailDialog"));
  queryDefaults = (await import("@/lib/query")).queryClient.getDefaultOptions();
  ({ UndoProvider } = await import("@/undo/UndoProvider"));
  ({ Toaster } = await import("@/components/ui/toast"));
  ({ api } = await import("@/lib/api"));
}, timeout);

beforeEach(async () => {
  cookie = "";
  server = spawn("bun", ["--no-env-file", resolve("src/test/fixtures/release-server.mjs"), "--draft"], {
    cwd: resolve(".."), stdio: ["ignore", "pipe", "pipe"],
  });
  const child = server;
  await new Promise<void>((resolve, reject) => {
    let output = "";
    let errors = "";
    child.stderr?.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`Server exited ${code}: ${errors}`)));
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const ready = output.split("\n").find((line) => line.startsWith("READY "));
      if (!ready) return;
      const value: unknown = JSON.parse(ready.slice(6));
      if (!value || typeof value !== "object" || !("origin" in value) || typeof value.origin !== "string") return;
      origin = value.origin;
      resolve();
    });
  });
  await api.post("/api/v1/auth/login", { username: "reviewer", password: "devpassword" });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}, timeout);

afterEach(async () => {
  release?.();
  failure = null; pause = null; release = null; delayed = false; rejectPaused = false;
  cleanup(); client?.clear();
  const child = server;
  if (child && child.exitCode === null && child.signalCode === null) await new Promise<void>((resolve) => {
    child.once("exit", () => resolve()); child.kill("SIGTERM");
  });
}, timeout);
afterAll(() => { notifyManager.setScheduler(defaultScheduler); vi.unstubAllGlobals(); configure({ asyncUtilTimeout: 1_000 }); });

function SessionProbe() { return <span data-testid="session">{useSession().session.kind}</span>; }

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname}{location.search}</span>;
}

function mount(children: ReactNode, path = "/") {
  const wrap = (content: ReactNode) => <QueryClientProvider client={client}><Toaster><SessionProvider><MemoryRouter initialEntries={[path]}><UndoProvider><SessionProbe /><LocationProbe />{content}</UndoProvider></MemoryRouter></SessionProvider></Toaster></QueryClientProvider>;
  const view = render(wrap(children));
  return { ...view, replace: (content: ReactNode) => view.rerender(wrap(content)) };
}

async function settled() {
  await waitFor(() => expect(screen.getByTestId("session").textContent).toBe("signedIn"));
  await waitFor(() => {
    const queries = client.getQueryCache().getAll();
    expect(queries.every((query) => query.state.fetchStatus === "idle")).toBe(true);
  });
}
async function finishPause() {
  pause = null;
  await act(async () => { release?.(); });
  await waitFor(() => expect(client.getMutationCache().getAll().every((mutation) => mutation.state.status !== "pending")).toBe(true));
}
function input(id: string): HTMLInputElement | HTMLTextAreaElement {
  const element = document.getElementById(id);
  if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) throw new Error(`Missing field ${id}`);
  return element;
}
function change(id: string, value: string) { fireEvent.change(input(id), { target: { value } }); }
async function submitLine(text = "Draft Cafe 420 from Test bank") {
  change("qa-line", text);
  fireEvent.keyDown(input("qa-line"), { key: "Enter" });
}
async function fillLine() {
  await submitLine();
  await waitFor(() => expect(delayed).toBe(true));
}
async function createTransaction(values: Record<string, unknown>) {
  return (await api.post<{ transaction: import("@/lib/types").Transaction }>("/api/v1/transactions", {
    accountId: "bank", amountCents: -35000, date: "2026-10-02", payeeName: "Draft Cafe", ...values,
  })).transaction;
}

test("one line reads into a draft card on the real server, and Save books it unchanged by the parse", async () => {
  mount(<QuickAddDialog open onOpenChange={() => undefined} />);
  await settled();
  await submitLine();
  await waitFor(() => expect(input("qa-amount").value).toBe("420.00"));
  expect(input("qa-payee").value).toBe("Draft Cafe");
  expect(document.getElementById("qa-category")?.textContent).toContain("Food");
  expect((await api.get<{ transactions: unknown[] }>("/api/v1/transactions/search")).transactions).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  await screen.findByText("Transaction logged");
  const rows = (await api.get<{ transactions: import("@/lib/types").Transaction[] }>("/api/v1/transactions/search")).transactions;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ accountId: "bank", amountCents: -42000, payeeName: "Draft Cafe", categoryId: "food", notes: "Parsed note" });
}, timeout);

test("a parser outage falls back to the form, which still saves", async () => {
  mount(<QuickAddDialog open onOpenChange={() => undefined} />);
  await settled();
  failure = (path) => path.includes("/quick-entry/parse");
  await submitLine("Draft Cafe 420");
  await screen.findByText("Could not read the line");
  failure = null;
  change("qa-amount", "420"); change("qa-payee", "Draft Cafe");
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  await screen.findByText("Transaction logged");
  expect((await api.get<{ transactions: unknown[] }>("/api/v1/transactions/search")).transactions).toHaveLength(1);
}, timeout);

test("old parse success cannot replace a manual edit or a reopened draft; current parsing still works", async () => {
  const view = mount(<QuickAddDialog open onOpenChange={() => undefined} />);
  await settled();
  pause = (path) => path.includes("/quick-entry/parse");
  await fillLine();
  fireEvent.click(screen.getByRole("button", { name: "Use the form" }));
  change("qa-amount", "17"); change("qa-payee", "Manual cafe"); change("qa-notes", "Manual note");
  await finishPause();
  expect(input("qa-amount").value).toBe("17"); expect(input("qa-payee").value).toBe("Manual cafe"); expect(input("qa-notes").value).toBe("Manual note");
  expect(screen.queryByRole("button", { name: "More fields" })).toBeNull();
  delayed = false; pause = (path) => path.includes("/quick-entry/parse");
  fireEvent.click(screen.getByRole("button", { name: "Type a line instead" }));
  await fillLine();
  view.replace(<QuickAddDialog open={false} onOpenChange={() => undefined} />);
  view.replace(<QuickAddDialog open onOpenChange={() => undefined} />);
  fireEvent.click(screen.getByRole("button", { name: "Use the form" }));
  change("qa-amount", "19"); change("qa-payee", "New cafe");
  await finishPause();
  expect(input("qa-amount").value).toBe("19"); expect(input("qa-payee").value).toBe("New cafe");
  fireEvent.click(screen.getByRole("button", { name: "Type a line instead" }));
  await submitLine();
  await waitFor(() => expect(input("qa-amount").value).toBe("420.00"));
  expect(input("qa-payee").value).toBe("Draft Cafe");
  expect((await api.get<{ transactions: unknown[] }>("/api/v1/transactions/search")).transactions).toHaveLength(0);
}, timeout);

test.each(["amount", "payee", "payee-return"])("accepted parse category matches the saved row after a %s edit", async (field) => {
  mount(<QuickAddDialog open onOpenChange={() => undefined} />);
  await settled();
  await submitLine();
  await waitFor(() => expect(input("qa-amount").value).toBe("420.00"));
  expect(document.getElementById("qa-category")?.textContent).toContain("Food");
  change("qa-amount", "400");
  if (field === "payee" || field === "payee-return") change("qa-payee", "Another cafe");
  if (field === "payee-return") change("qa-payee", "Draft Cafe");
  await settled();
  const changedPayee = field === "payee" || field === "payee-return";
  expect(document.getElementById("qa-category")?.textContent).toContain(changedPayee ? "Uncategorised" : "Food");
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  await screen.findByText("Transaction logged");
  const rows = (await api.get<{ transactions: import("@/lib/types").Transaction[] }>("/api/v1/transactions/search")).transactions;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ amountCents: -40000, categoryId: changedPayee ? null : "food", payeeName: field === "payee" ? "Another cafe" : "Draft Cafe", notes: "Parsed note" });
}, timeout);

test("a line edit drops an old failure and pending feedback from a replaced draft", async () => {
  const view = mount(<QuickAddDialog open onOpenChange={() => undefined} />);
  await settled(); pause = (path) => path.includes("/quick-entry/parse"); rejectPaused = true;
  await fillLine(); change("qa-line", "New line 19");
  expect(screen.getByRole("button", { name: "Read the line" }).hasAttribute("disabled")).toBe(false);
  await finishPause();
  expect(screen.queryByText("Could not read the line")).toBeNull();
  expect(input("qa-line").value).toBe("New line 19");
  delayed = false; pause = (path) => path.includes("/quick-entry/parse");
  await fillLine();
  view.replace(<QuickAddDialog open={false} onOpenChange={() => undefined} />);
  view.replace(<QuickAddDialog open onOpenChange={() => undefined} />);
  change("qa-line", "Current line 19");
  await finishPause();
  expect(screen.queryByText("Could not read the line")).toBeNull();
  expect(screen.getByRole("button", { name: "Read the line" }).hasAttribute("disabled")).toBe(false);
}, timeout);

test("Log account failure has a Retry that preserves the draft", async () => {
  failure = (path) => path === "/api/v1/accounts";
  mount(<QuickAddDialog open onOpenChange={() => undefined} />);
  await screen.findByText("Could not load accounts.", { exact: false });
  fireEvent.click(await screen.findByRole("button", { name: "Use the form" }));
  change("qa-amount", "17"); change("qa-payee", "Retry cafe"); change("qa-notes", "Keep notes"); change("qa-date", "2026-10-01");
  failure = null; fireEvent.click(screen.getByRole("button", { name: "Retry accounts" }));
  await settled();
  expect(input("qa-amount").value).toBe("17"); expect(input("qa-payee").value).toBe("Retry cafe"); expect(input("qa-notes").value).toBe("Keep notes"); expect(input("qa-date").value).toBe("2026-10-01");
  expect(screen.queryByText("Could not load accounts.", { exact: false })).toBeNull();
}, timeout);

test("each reconciliation target requires fresh consent and pending controls keep it fixed", async () => {
  const view = mount(<ReconcileDialog open account={{ id: "bank", name: "Test bank" }} onOpenChange={() => undefined} />);
  change("recon-balance", "100"); fireEvent.click(screen.getByRole("button", { name: "Compare and lock matches" }));
  await screen.findByRole("checkbox"); fireEvent.click(screen.getByRole("checkbox"));
  change("recon-balance", "200"); fireEvent.click(screen.getByRole("button", { name: "Compare and lock matches" }));
  await screen.findByRole("checkbox");
  expect(screen.getByRole("checkbox").getAttribute("aria-checked")).toBe("false");
  expect(screen.getByRole("button", { name: "Add adjustment and lock" }).hasAttribute("disabled")).toBe(true);
  view.replace(<ReconcileDialog open account={{ id: "savings", name: "Savings" }} onOpenChange={() => undefined} />);
  expect(input("recon-balance").value).toBe(""); expect(screen.queryByRole("checkbox")).toBeNull();
  change("recon-balance", "300"); pause = (path) => path.endsWith("/reconcile");
  fireEvent.click(screen.getByRole("button", { name: "Compare and lock matches" }));
  await waitFor(() => expect(delayed).toBe(true));
  expect(input("recon-balance").disabled).toBe(true);
  expect(screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(true);
  await finishPause();
  expect((await api.get<{ transactions: unknown[] }>("/api/v1/transactions/search")).transactions).toHaveLength(0);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Add adjustment and lock" }));
  await waitFor(() => expect(client.getMutationCache().getAll().every((mutation) => mutation.state.status !== "pending")).toBe(true));
  const rows = (await api.get<{ transactions: import("@/lib/types").Transaction[] }>("/api/v1/transactions/search")).transactions;
  expect(rows).toHaveLength(1); expect(rows[0]?.accountId).toBe("savings"); expect(rows[0]?.amountCents).toBe(30000); expect(rows[0]?.reconciled).toBe(true);
}, timeout);

test("Accounts and Plan recover a cold household-date failure, including an invalid month", async () => {
  failure = (path) => path.startsWith("/api/v1/overview");
  const view = mount(<AccountsPage />);
  await screen.findByText("Could not load the household date. Monthly spending is unavailable.");
  expect(screen.queryByText("Loading")).toBeNull();
  failure = null; fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await settled(); expect(screen.queryByText("Could not load the household date. Monthly spending is unavailable.")).toBeNull();
  view.unmount(); client.clear(); failure = (path) => path.startsWith("/api/v1/overview");
  mount(<BudgetPage />, "/budget?month=bogus");
  await screen.findByRole("button", { name: "Try again" });
  failure = null; fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await settled(); expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(); expect(screen.getByRole("heading", { name: "Plan", level: 1 })).toBeTruthy();
}, timeout);

type StoredTransaction = import("@/lib/types").Transaction;
async function stored(id: string) {
  return (await api.get<{ transaction: StoredTransaction }>(`/api/v1/transactions/${id}`)).transaction;
}
async function mountDetail(transaction: StoredTransaction) {
  const { accounts } = await api.get<{ accounts: import("@/lib/types").Account[] }>("/api/v1/accounts");
  return mount(<TransactionDetailDialog transaction={transaction} accounts={accounts} categories={[]} tags={[]}
    open onOpenChange={() => undefined} onDeleted={() => undefined} />);
}

test("a reconciled card payment offers no action; an open one asks which entry is the other side and links that one", async () => {
  const locked = await createTransaction({ payeeName: "CRED", amountCents: -51000, cleared: true });
  await api.post("/api/v1/accounts/bank/reconcile", { targetBalanceCents: -51000 });
  let view = await mountDetail(await stored(locked.id));
  await settled();
  expect(screen.queryByRole("button", { name: "This is a card payment" })).toBeNull();
  view.unmount(); client.clear();

  const first = await createTransaction({ accountId: "card-a", amountCents: 12300, payeeName: "First candidate", date: "2026-10-02" });
  const second = await createTransaction({ accountId: "card-a", amountCents: 12300, payeeName: "Second candidate", date: "2026-10-03" });
  const source = await createTransaction({ payeeName: "CRED", amountCents: -12300 });
  view = await mountDetail(await stored(source.id));
  await settled();
  const other = await screen.findByLabelText("Other account");
  fireEvent.change(other, { target: { value: "card-a" } });
  fireEvent.click(screen.getByRole("button", { name: "This is a card payment" }));
  await screen.findByText(/More than one transaction on First card can be the other side/);
  const secondChoice = await screen.findByRole("button", { name: /Second candidate/ });
  expect(screen.getByRole("button", { name: /First candidate/ }).textContent).toContain("₹123.00");
  fireEvent.click(secondChoice);
  await screen.findByText("Changed to a transfer.");
  const converted = await stored(source.id);
  expect(converted.transferGroupId).toBeTruthy();
  expect(converted.transferGroupId).toBe((await stored(second.id)).transferGroupId);
  expect((await stored(first.id)).transferGroupId).toBeNull();
  view.unmount();
}, timeout);

test("Activity detail waits for explicit Retry after a transient read failure", async () => {
  client.setDefaultOptions({ ...queryDefaults, queries: { ...queryDefaults.queries, retryDelay: 0 } });
  const transaction = await createTransaction({ payeeName: "Activity retry cafe" });
  let detailReads = 0;
  failure = (path) => path === `/api/v1/transactions/${transaction.id}` && ++detailReads === 1;
  mount(<TransactionsPage />, `/transactions?range=all&transaction=${transaction.id}`);
  await screen.findByText("Could not load this transaction.");
  await settled();
  expect(detailReads).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("dialog", { name: "Activity retry cafe" });
  await settled();
  expect(detailReads).toBe(2);
}, timeout);

type StoredCapture = import("@/api/captures").Capture;
async function openCaptures() {
  return (await api.get<{ captures: StoredCapture[] }>("/api/v1/captures")).captures;
}

test("Add it opens the form filled from the message and books it on confirm", async () => {
  mount(<UnreadCapturesLine enabled />);
  await settled();
  expect(screen.getByText(/1 bank message could not be read/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add it" }));
  const dialog = await screen.findByRole("dialog", { name: "Add bank message" });
  expect(dialog.textContent).toContain("Rs.350 debited at Draft Cafe Ref UICAPTURE");
  expect(dialog.textContent).toContain("The message names no account.");
  await settled();
  const amount = dialog.querySelector<HTMLInputElement>("input[inputmode=decimal]");
  expect(amount?.value).toBe("350.00");
  expect(screen.getByRole("combobox", { name: "Payee" })).toHaveProperty("value", "Draft Cafe");
  expect(dialog.textContent).toContain("Test bank");
  expect(dialog.textContent).toContain("Food");
  fireEvent.change(amount!, { target: { value: "360" } });
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  await screen.findByText("Transaction added");
  const rows = (await api.get<{ transactions: StoredTransaction[] }>("/api/v1/transactions/search")).transactions;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ accountId: "bank", amountCents: -36000, payeeName: "Draft Cafe", categoryId: "food", origin: "sms", date: "2026-10-02", cleared: true });
  expect(await openCaptures()).toHaveLength(0);
  await settled();
  expect(screen.queryByText(/could not be read/)).toBeNull();
  expect(screen.queryByRole("dialog", { name: "Add bank message" })).toBeNull();
}, timeout);

test("Delete message removes the message and books nothing", async () => {
  mount(<UnreadCapturesLine enabled />);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Add it" }));
  await screen.findByRole("dialog", { name: "Add bank message" });
  fireEvent.click(screen.getByRole("button", { name: "Delete message" }));
  await screen.findByText("Message deleted.");
  expect(await openCaptures()).toHaveLength(0);
  expect((await api.get<{ transactions: unknown[] }>("/api/v1/transactions/search")).transactions).toHaveLength(0);
  await settled();
  expect(screen.queryByText(/could not be read/)).toBeNull();
}, timeout);

test("a message another entry already holds links to it and offers a View of that exact row", async () => {
  const held = await createTransaction({ id: "11111111-1111-4111-8111-111111111111", origin: "sms", originRef: "sms:ref:UICAPTURE" });
  const heldRow = await stored(held.id);
  mount(<UnreadCapturesLine enabled />);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Add it" }));
  await screen.findByRole("dialog", { name: "Add bank message" });
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  await screen.findByText("This message is already in Activity.");
  expect(await openCaptures()).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "View" }));
  expect(screen.getByTestId("location").textContent).toBe(`/transactions?range=all&transaction=${held.id}`);
  expect(await stored(held.id)).toEqual(heldRow);
  expect((await api.get<{ transactions: unknown[] }>("/api/v1/transactions/search")).transactions).toHaveLength(1);
}, timeout);

test("search waits for the current query and uses the server count", async () => {
  const rows: import("@/lib/types").Transaction[] = [];
  for (let i = 0; i < 205; i += 1) rows.push(await createTransaction({ payeeName: "Count Cafe", amountCents: -100, categoryId: "food" }));
  const response = await api.get<{ transactions: import("@/lib/types").Transaction[]; totals: import("@/api/transactions").RegisterTotals; nextCursor: string }>("/api/v1/transactions/search?startDate=2026-10-01&endDate=2026-10-31&query=Count&totals=register&limit=200");
  const next = await api.get<{ transactions: import("@/lib/types").Transaction[] }>(`/api/v1/transactions/search?startDate=2026-10-01&endDate=2026-10-31&query=Count&limit=200&cursor=${encodeURIComponent(response.nextCursor)}`);
  expect(response.totals.entryCount).toBe(205);
  expect(response.transactions.length + next.transactions.length).toBe(205);
  mount(<TransactionsPage />, "/transactions?range=all");
  await settled(); pause = (path) => path.includes("/transactions/search") && path.includes("query=Count");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search transactions" }), { target: { value: "Count" } });
  const scope = screen.getByRole("status", { name: "Search scope" });
  expect(scope.textContent).toContain("Searching…");
  await waitFor(() => expect(delayed).toBe(true));
  expect(scope.textContent).toContain("Searching…");
  pause = null; release?.();
  await waitFor(() => expect(scope.textContent).toContain("205 matches"));
  await settled();
  failure = (path) => path.includes("/transactions/search") && path.includes("query=Missing");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search transactions" }), { target: { value: "Missing" } });
  expect(scope.textContent).toContain("Searching…");
  await waitFor(() => expect(scope.textContent).toContain("Search unavailable"));
  expect(scope.textContent).not.toContain("0 matches");
}, timeout);

test("Log distinguishes pending accounts from a genuinely empty account list", async () => {
  pause = (path) => path === "/api/v1/accounts";
  const view = mount(<QuickAddDialog open onOpenChange={() => undefined} />);
  await screen.findByText("Loading accounts…");
  // With AI on, Log opens on the one-line entry once settings arrive; choose the form either way.
  const useForm = screen.queryByRole("button", { name: "Use the form" });
  if (useForm) fireEvent.click(useForm);
  change("qa-amount", "25");
  expect(screen.getByRole("button", { name: "Log expense" }).hasAttribute("disabled")).toBe(true);
  await waitFor(() => expect(delayed).toBe(true));
  await finishPause();
  await waitFor(() => expect(screen.queryByText("Loading accounts…")).toBeNull());
  expect(input("qa-amount").value).toBe("25");
  view.unmount(); client.clear();
  for (const id of ["bank", "savings", "card-a", "card-b"]) await api.del(`/api/v1/accounts/${id}`);
  mount(<QuickAddDialog open onOpenChange={() => undefined} />);
  await screen.findByText("Add an account first. Then log the transaction in it.");
  expect(screen.queryByLabelText("Amount")).toBeNull();
  expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();
}, timeout);
