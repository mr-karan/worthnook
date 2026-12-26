/** @vitest-environment jsdom */
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import page from "../../index.html?raw";
import { App } from "@/App";
import { invalidateLedger } from "@/api/ledger";
import { Toaster } from "@/components/ui/toast";
import { SessionSync } from "@/hooks/useSession";
import { queryClient } from "@/lib/query";
import { start } from "@/pages/pages";
import { authStatus, bootstrap, deferred, mockServer, stubMatchMedia } from "@/test/harness";
import { UndoProvider } from "@/undo/UndoProvider";

const KEY = "worthnook_last_visit";
const overview = {
  currencyCode: "INR", otherCategoryCents: 0, categories: [], recentActivity: [], comparison: { available: false, reason: "No baseline" },
  flows: { grossCents: 0, refundsCents: 0, spendingCents: 0, incomeCents: 0, investingCents: 0, unclassifiedInflowCents: 0, transfersCents: 0, repaymentsCents: 0 },
  period: { kind: "month", month: "2026-12", startDate: "2026-12-01", endDate: "2026-12-06", cycleEnd: "2026-12-31", salaryDay: 1, today: "2026-12-06", isCurrent: true, nextAsOf: null, previousAsOf: null,
    comparison: { days: 6, shortened: false, current: { startDate: "2026-12-01", endDate: "2026-12-06" }, previous: { startDate: "2026-11-01", endDate: "2026-11-06" } } },
};
/** A server whose first account has this name. */
const server = (name: string, routes: Record<string, unknown> = {}) => mockServer({
  "GET /api/v1/auth/status": authStatus, "GET /api/v1/overview": overview, "GET /api/v1/reports/spending-room": null, "GET /api/v1/reports/reconcile": null,
  "GET /api/v1/accounts/a-hdfc/reconcile": { account: null, cleared: [], uncleared: [] },
  "GET /api/v1/bootstrap": { ...bootstrap, accounts: bootstrap.accounts.map((account, at) => at ? account : { ...account, name }) }, ...routes,
});

const inlineScript = /lastVisit\.ts saves it\. -->\s*<script>([\s\S]*?)<\/script>/.exec(page)![1];
/** The browser loads index.html and runs its script. */
function load(address = "/app/overview", build = "index-A.js") {
  history.replaceState(null, "", address);
  document.body.innerHTML = `<div id="root">Loading Worthnook…</div><script type="module" src="/app/assets/${build}"></script>`;
  new Function(inlineScript)();
}
const root = () => document.getElementById("root")!;
/** Then main.tsx runs. */
async function run(address = "/app/overview") {
  const url = new URL(address, "http://localhost");
  await start(queryClient, url);
  render(
    <QueryClientProvider client={queryClient}>
      <SessionSync />
      <Toaster><UndoProvider><MemoryRouter basename="/app" initialEntries={[address]}><App /></MemoryRouter></UndoProvider></Toaster>
    </QueryClientProvider>, { container: root() },
  );
}
const pause = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));
const settle = () => waitFor(() => {
  expect(document.querySelector("#main-content h1")).toBeTruthy();
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  expect(queryClient.isFetching({ type: "active" })).toBe(0);
}, { timeout: 5_000 });
function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}
/** The app was used and left on this page. */
async function visit(name: string, address = "/app/overview", routes?: Record<string, unknown>) {
  server(name, routes);
  load(address);
  await run(address);
  await settle();
  setHidden(true);
  close();
}
function close() {
  cleanup();
  queryClient.clear();
  Reflect.deleteProperty(document, "hidden");
}

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", class { static CLOSED = 2; addEventListener() {} close() {} }); 
  stubMatchMedia((query) => query.includes("1024px"));
});
afterEach(() => { close(); vi.unstubAllGlobals(); });

test("the last visit's figures show at once, dated and out of reach, until the server answers", async () => {
  await visit("Old bank");
  const status = deferred<unknown>();
  const calls = server("New bank", { "GET /api/v1/auth/status": () => status.promise });
  load("/app/?source=pwa");
  expect(root().textContent).toContain("Old bank");
  expect(screen.getByText(/^Figures from .*\d.*\. Getting the latest…$/).closest("[inert]")).toBeNull();
  expect(root().querySelector("[inert]")?.textContent).toContain("Old bank");
  const running = run("/app/overview");
  await pause(50);
  // Nothing on the old page works, whatever reaches it.
  for (const button of root().querySelectorAll("button")) button.click();
  fireEvent.keyDown(document.body, { key: "n" });
  await pause(50);
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(root().textContent).toContain("Old bank");
  status.resolve(authStatus);
  await running;
  expect((await screen.findAllByText("New bank")).length).toBeGreaterThan(0);
  expect(document.body.textContent).not.toContain("Old bank");
  expect(document.body.textContent).not.toContain("Figures from");
  expect(calls.every((call) => call.method === "GET")).toBe(true);
});

test("text that looks like HTML stays text", async () => {
  await visit("<img src=x onerror=alert(1)>");
  load();
  expect(root().textContent).toContain("<img src=x onerror=alert(1)>");
  expect(root().querySelector("[onerror]")).toBeNull();
});

test.each([
  ["another build", () => load("/app/overview", "index-B.js")],
  ["another window width", () => { vi.stubGlobal("innerWidth", 390); load(); }],
  ["another page", () => load("/app/budget")],
  ["an earlier month", () => load("/app/overview?asOf=2026-11-30")],
  ["a damaged copy", () => { localStorage.setItem(KEY, "{"); load(); }],
])("the copy is not shown for %s", async (_name, open) => {
  await visit("Old bank");
  expect(localStorage.getItem(KEY)).toContain("Old bank");
  open();
  expect(root().textContent).toBe("Loading Worthnook…");
});

test.each([
  ["a page other than Overview", "/app/budget", {}],
  ["an earlier month", "/app/overview?asOf=2026-11-30", {}],
  ["figures that did not all load", "/app/overview", { "GET /api/v1/reports/spending-room": () => new Response("{}", { status: 403 }) }],
])("nothing is kept from %s", async (_name, address, routes) => {
  await visit("Old bank", address, routes);
  expect(localStorage.getItem(KEY) ?? "").not.toContain("Old bank");
});

test("a change removes the copy", async () => {
  await visit("Old bank");
  void invalidateLedger(queryClient);
  load();
  expect(root().textContent).toBe("Loading Worthnook…");
});

const nobody = { ...authStatus, loggedIn: false, owner: undefined };
test.each([
  ["nobody", nobody],
  ["someone else", { ...authStatus, user: { username: "asha", name: "Asha" } }],
  ["another household", { ...authStatus, owner: { username: "asha", name: "Asha" } }],
])("the copy goes the moment the server says %s is signed in, and for good", async (_name, answer) => {
  await visit("Old bank");
  const slow = deferred<unknown>();
  server("New bank", { "GET /api/v1/auth/status": answer, "GET /api/v1/bootstrap": () => slow.promise });
  load();
  expect(root().textContent).toContain("Old bank");
  void run();
  await waitFor(() => expect(document.body.textContent).not.toContain("Old bank"));
  expect(localStorage.getItem(KEY)).not.toContain("Old bank");
});

test("the copy goes when the sign-in check fails", async () => {
  await visit("Old bank");
  server("New bank", { "GET /api/v1/auth/status": () => { throw new TypeError("offline"); }, "GET /api/v1/bootstrap": () => new Promise(() => {}) });
  load();
  void run();
  await waitFor(() => expect(document.body.textContent).not.toContain("Old bank"));
});

test("signing out removes the copy, and a tab still open from before cannot save it again", async () => {
  await visit("Old bank");
  // Another tab signs out while this one is open.
  server("Old bank");
  load();
  await run();
  await settle();
  localStorage.setItem(KEY, String(Date.now() + 1));
  setHidden(true);
  expect(localStorage.getItem(KEY)).not.toContain("Old bank");
  setHidden(false);
  localStorage.setItem(KEY, "{}");
  server("Old bank", { "POST /api/v1/auth/logout": {}, "GET /api/v1/auth/status": nobody });
  fireEvent.click(screen.getAllByRole("button", { name: /Karan/ })[0]);
  fireEvent.click(await screen.findByRole("menuitem", { name: /Log out|Sign out/ }));
  await screen.findByRole("heading", { name: "Log in" });
  expect(Number(localStorage.getItem(KEY))).toBeGreaterThan(0);
});
