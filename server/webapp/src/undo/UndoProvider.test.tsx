/** @vitest-environment jsdom */
/// <reference types="node" />
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createServer, type ServerResponse } from "node:http";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider, QueryObserver, onlineManager } from "@tanstack/react-query";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import type { AccountsResponse, Transaction } from "@/lib/types";
import type { AssignmentChange, BudgetPlan } from "@/api/budget";

const realFetch = globalThis.fetch;
const directory = mkdtempSync(resolve(tmpdir(), "worthnook-undo-"));
let server: ChildProcess | undefined;
let upstream = "";
let cookie = "";
let fault: "none" | "holdPatch" | "dropMove" = "none";
let failAssignAt = 0;
let assigns = 0;
let held: { response: ServerResponse; forward: () => Promise<void> } | undefined;
let moves = 0;
let proxyUrl = "";
const proxy = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  if (request.url === "/api/v1/budget/assign") {
    assigns++;
    if (assigns === failAssignAt) {
      response.writeHead(503, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "Injected assign outage" }));
      return;
    }
  }
  const drop = fault === "dropMove" && request.url === "/api/v1/budget/move";
  if (drop) fault = "none";
  const forward = async () => {
    const result = await realFetch(`${upstream}${request.url}`, {
      method: request.method,
      headers: { cookie: request.headers.cookie ?? "", "content-type": "application/json", origin: "http://localhost:5181" },
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    const body = await result.text();
    if (request.url === "/api/v1/budget/move" && result.ok) moves++;
    if (drop) {
      response.writeHead(200, { "content-type": "application/json", "content-length": "100000" });
      response.write("{");
      setTimeout(() => response.destroy(), 20);
      return;
    }
    response.writeHead(result.status, { "content-type": "application/json", "set-cookie": result.headers.getSetCookie() });
    response.end(body);
  };
  if (fault === "holdPatch" && request.method === "PATCH") {
    fault = "none";
    held = { response, forward };
    return;
  }
  await forward();
});

let modules: {
  api: typeof import("@/lib/api");
  session: typeof import("@/hooks/useSession");
  undo: typeof import("./UndoProvider");
  query: typeof import("@/lib/query");
};
let undoState: ReturnType<typeof import("./UndoProvider").useUndo> | undefined;
let sessionState: ReturnType<typeof import("@/hooks/useSession").useSession> | undefined;
let inverseSettled = false;
const month = "2026-10";

beforeAll(async () => {
  const portProbe = createServer();
  await new Promise<void>((done) => portProbe.listen(0, "127.0.0.1", done));
  const address = portProbe.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  const port = address.port;
  await new Promise<void>((done) => portProbe.close(() => done()));
  const env = {
    ...process.env,
    WORTHNOOK_DATA_DIR: directory,
    WORTHNOOK_DB_PATH: resolve(directory, "ledger.db"),
    WORTHNOOK_PORT: String(port),
    WORTHNOOK_HOST: "127.0.0.1",
    WORTHNOOK_TIMEZONE: "Asia/Kolkata",
    WORTHNOOK_BACKUP_INTERVAL_HOURS: "0",
    WORTHNOOK_PUBLIC_URL: "http://localhost:5181",
  };
  const cwd = resolve(process.cwd(), "..");
  execFileSync("bun", ["scripts/seed-demo.ts", "--force", "--dev-passwords"], { cwd, env, stdio: "pipe" });
  server = spawn("bun", ["src/index.ts"], { cwd, env, stdio: "pipe" });
  upstream = `http://127.0.0.1:${port}`;
  await vi.waitFor(async () => expect((await realFetch(`${upstream}/api/v1/health`)).ok).toBe(true), { timeout: 15000 });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const proxyAddress = proxy.address();
  if (!proxyAddress || typeof proxyAddress === "string") throw new Error("Missing proxy port");
  proxyUrl = `http://127.0.0.1:${proxyAddress.port}`;
  vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init: RequestInit = {}) => {
    const response = await realFetch(new URL(String(input), proxyUrl), {
      ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), cookie },
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) cookie = cookies.map((value) => value.split(";")[0]).join("; ");
    return response;
  });
  modules = {
    api: await import("@/lib/api"), session: await import("@/hooks/useSession"),
    undo: await import("./UndoProvider"), query: await import("@/lib/query"),
  };
}, 60000);

afterEach(() => {
  cleanup();
  modules.query.queryClient.clear();
  fault = "none";
  failAssignAt = 0;
  onlineManager.setOnline(true);
  held?.response.destroy();
  held = undefined;
  undoState = undefined;
  sessionState = undefined;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  proxy.closeAllConnections();
  await new Promise<void>((done) => proxy.close(() => done()));
  if (server && server.exitCode === null) {
    const exited = new Promise<void>((done) => server?.once("exit", () => done()));
    server.kill();
    await exited;
  }
  rmSync(directory, { recursive: true, force: true });
});

async function login(username = "dev") {
  const response = await realFetch(`${upstream}/api/v1/auth/login`, {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:5181" },
    body: JSON.stringify({ username, password: "devpassword" }),
  });
  expect(response.status).toBe(200);
  cookie = response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
}
async function mount() {
  if (!cookie) await login();
  const { SessionProvider, useSession } = modules.session;
  const { UndoProvider, useUndo } = modules.undo;
  function Probe() { undoState = useUndo(); sessionState = useSession(); return null; }
  const { Toaster } = await import("@/components/ui/toast");
  render(<QueryClientProvider client={modules.query.queryClient}><SessionProvider><UndoProvider><Probe /><Toaster /></UndoProvider></SessionProvider></QueryClientProvider>);
  await waitFor(() => expect(sessionState?.session.kind).toBe("signedIn"));
  inverseSettled = false;
  modules.query.queryClient.getMutationCache().subscribe((event) => {
    if (event.type === "updated" && (event.mutation.state.status === "error" || event.mutation.state.status === "success")) inverseSettled = true;
  });
}
async function makeTxn() {
  const accounts = await modules.api.api.get<AccountsResponse>("/api/v1/accounts");
  const account = accounts.accounts[0];
  if (!account) throw new Error("Missing seeded account");
  const result = await modules.api.api.post<{ transaction: Transaction }>("/api/v1/transactions", {
    accountId: account.id, amountCents: -100, date: "2026-10-04", payeeName: "B",
  });
  return result.transaction.id;
}
function track(id: string, previous: string, label: string) {
  act(() => undoState?.trackTxnEdit({ transactionId: id, previousPatch: { payeeName: previous }, label }));
}
async function startHeld(id: string) {
  track(id, "A", "Edit B");
  fault = "holdPatch";
  act(() => { undoState?.undo(); undoState?.undo(); });
  await waitFor(() => expect(held).toBeDefined());
  expect(undoState?.canUndo).toBe(false);
}
async function release(success: boolean) {
  if (!held) throw new Error("Missing held inverse");
  await act(async () => {
    if (success) await held?.forward();
    else {
      held?.response.writeHead(503, { "content-type": "application/json" });
      held?.response.end(JSON.stringify({ error: "Injected transport outage" }));
    }
  });
  await waitFor(() => expect(inverseSettled).toBe(true));
}

test.each([false, true])("late inverse completion after logout and login is ignored (success=%s)", async (success) => {
  await mount();
  const id = await makeTxn();
  await startHeld(id);
  // Keep a callback from the old session to represent a late forward save.
  const oldTrack = undoState?.trackTxnEdit;
  await act(async () => sessionState?.logOut());
  cookie = "";
  expect(sessionState?.session.kind).toBe("signedOut");
  expect(undoState?.count).toBe(0);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  await act(async () => sessionState?.logIn("dev2", "devpassword"));
  await waitFor(() => expect(sessionState?.session.kind).toBe("signedIn"));
  track(id, "C", "New session edit");
  await release(success);
  act(() => oldTrack?.({ transactionId: id, previousPatch: { payeeName: "A" }, label: "Late old edit" }));
  expect(undoState?.count).toBe(1);
  expect(undoState?.canUndo).toBe(true);
  expect(screen.getByText("New session edit")).toBeDefined();
});

test.each([false, true])("a newer edit stays first after an inverse completes (success=%s)", async (success) => {
  await mount();
  const id = await makeTxn();
  await startHeld(id);
  await modules.api.api.patch(`/api/v1/transactions/${id}`, { payeeName: "C" });
  track(id, "B", "Edit C");
  await release(success);
  expect(undoState?.count).toBe(1);
  expect(screen.getByText("Edit C")).toBeDefined();
  inverseSettled = false;
  act(() => undoState?.undo());
  await waitFor(() => expect(inverseSettled).toBe(true));
  const result = await modules.api.api.get<{ transaction: Transaction }>(`/api/v1/transactions/${id}`);
  expect(result.transaction.payeeName).toBe("B");
  expect(undoState?.count).toBe(0);
});

test("repeated edits replace the Undo toast without losing history", async () => {
  await mount();
  const id = await makeTxn();
  await modules.api.api.patch(`/api/v1/transactions/${id}`, { payeeName: "C" });
  track(id, "B", "Edit C");
  await modules.api.api.patch(`/api/v1/transactions/${id}`, { payeeName: "D" });
  track(id, "C", "Edit D");
  await waitFor(() => expect(screen.queryByText("Edit C")).toBeNull());
  expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Undo" }).closest('[data-slot="toast"]')?.textContent).toContain("Edit D");
  expect(undoState?.count).toBe(2);
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(inverseSettled).toBe(true));
  const result = await modules.api.api.get<{ transaction: Transaction }>(`/api/v1/transactions/${id}`);
  expect(result.transaction.payeeName).toBe("C");
  expect(undoState?.count).toBe(1);
});

test("success feedback owns one Undo action and restores the server note", async () => {
  await mount();
  const id = await makeTxn();
  await modules.api.api.patch(`/api/v1/transactions/${id}`, { notes: "Original note" });
  await modules.api.api.patch(`/api/v1/transactions/${id}`, { notes: null });
  act(() => undoState?.trackTxnEdit({
    transactionId: id, previousPatch: { notes: "Original note" }, label: "Changes saved",
  }));
  const action = await screen.findByRole("button", { name: "Undo" });
  const notification = action.closest('[data-slot="toast"]');
  expect(notification?.textContent).toContain("Changes saved");
  expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
  fireEvent.click(action);
  await waitFor(() => expect(inverseSettled).toBe(true));
  const result = await modules.api.api.get<{ transaction: Transaction }>(`/api/v1/transactions/${id}`);
  expect(result.transaction.notes).toBe("Original note");
  expect(undoState?.count).toBe(0);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).toBeNull());
});

test("a committed move with a truncated response is consumed and refreshes server truth", async () => {
  await mount();
  const { useBudgetPlan } = await import("@/api/budget");
  let planState: ReturnType<typeof useBudgetPlan> | undefined;
  function PlanProbe() { planState = useBudgetPlan(month); return null; }
  render(<QueryClientProvider client={modules.query.queryClient}><PlanProbe /></QueryClientProvider>);
  await waitFor(() => expect(planState?.isSuccess).toBe(true));
  const categories = planState?.data?.groups.flatMap((group) => group.categories).filter((category) => !category.isCreditCardPayment);
  const first = categories?.[0];
  const second = categories?.[1];
  if (!first || !second) throw new Error("Missing seeded categories");
  for (const category of [first, second]) await modules.api.api.post("/api/v1/budget/assign", { categoryId: category.categoryId, month, assignedCents: 10000 });
  await modules.api.api.post("/api/v1/budget/move", { month, fromCategoryId: first.categoryId, toCategoryId: second.categoryId, amountCents: 100 });
  const before = await modules.api.api.get<BudgetPlan>(`/api/v1/budget/plan?month=${month}`);
  act(() => modules.query.queryClient.setQueryData(["budget", month], before));
  act(() => undoState?.trackMove({ month, fromCategoryId: first.categoryId, toCategoryId: second.categoryId, amountCents: 100, previousToAssignedCents: 10000, label: "Move 100" }));
  const moveCount = moves;
  fault = "dropMove";
  act(() => undoState?.undo());
  await waitFor(() => expect(inverseSettled).toBe(true));
  expect(undoState?.count).toBe(0);
  expect(undoState?.canUndo).toBe(false);
  await waitFor(() => expect([first, second].map((category) => planState?.data?.groups.flatMap((group) => group.categories).find((row) => row.categoryId === category.categoryId)?.assignedCents)).toEqual([10000, 10000]));
  expect(screen.getByText("Undo failed. Check the transaction.")).toBeDefined();
  act(() => undoState?.undo());
  await new Promise((done) => setTimeout(done, 50));
  expect(moves).toBe(moveCount + 1);
});

test("a failed inverse stays consumed while signed out", async () => {
  await mount();
  await startHeld(await makeTxn());
  await act(async () => sessionState?.logOut());
  cookie = "";
  await release(false);
  expect(undoState?.count).toBe(0);
  expect(undoState?.canUndo).toBe(false);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(screen.queryByText("Undo failed. Check the transaction.")).toBeNull();
});

test("a partially completed batch stops on failure and never offers a retry", async () => {
  await mount();
  const plan = await modules.api.api.get<BudgetPlan>(`/api/v1/budget/plan?month=${month}`);
  const categories = plan.groups.flatMap((group) => group.categories).filter((category) => !category.isCreditCardPayment).slice(0, 3);
  expect(categories).toHaveLength(3);
  for (const category of categories) await modules.api.api.post("/api/v1/budget/assign", { categoryId: category.categoryId, month, assignedCents: 1500 });
  act(() => undoState?.trackAssignBatch({
    month, label: "Fund categories",
    assignments: categories.map((category) => ({ categoryId: category.categoryId, previousAssignedCents: 1000 })),
  }));
  const before = assigns;
  failAssignAt = before + 2;
  act(() => undoState?.undo());
  await waitFor(() => expect(screen.getByText("Undo failed. Check the transaction.")).toBeDefined());
  const after = await modules.api.api.get<BudgetPlan>(`/api/v1/budget/plan?month=${month}`);
  expect(categories.map((category) => after.groups.flatMap((group) => group.categories).find((row) => row.categoryId === category.categoryId)?.assignedCents)).toEqual([1000, 1500, 1500]);
  expect(undoState?.count).toBe(0);
  act(() => undoState?.undo());
  await new Promise((done) => setTimeout(done, 50));
  expect(assigns).toBe(before + 2);
});

test("Auto-Assign undo restores every assignment the command changed", async () => {
  await mount();
  const plan = await modules.api.api.get<BudgetPlan>(`/api/v1/budget/plan?month=${month}`);
  const categories = plan.groups.flatMap((group) => group.categories).filter((category) => !category.isCreditCardPayment).slice(0, 2);
  expect(categories).toHaveLength(2);
  const before = new Map<string, number>();
  for (const [index, category] of categories.entries()) {
    const assignedCents = 700 + index * 100;
    await modules.api.api.post("/api/v1/budget/assign", { categoryId: category.categoryId, month, assignedCents });
    before.set(category.categoryId, assignedCents);
  }
  const result = await modules.api.api.post<BudgetPlan & { changes: AssignmentChange[] }>(
    "/api/v1/budget/auto-assign", { month, strategy: "reset_assigned", categoryIds: categories.map((category) => category.categoryId) });
  expect(result.changes.map((change) => change.previousAssignedCents)).toEqual([700, 800]);
  act(() => undoState?.trackAssignBatch({ month, label: "Reset assigned to zero applied", assignments: result.changes }));
  act(() => undoState?.undo());
  await waitFor(() => expect(screen.getByText("Undid: Reset assigned to zero applied")).toBeDefined());
  const after = await modules.api.api.get<BudgetPlan>(`/api/v1/budget/plan?month=${month}`);
  const assigned = new Map(after.groups.flatMap((group) => group.categories).map((row) => [row.categoryId, row.assignedCents]));
  for (const [categoryId, cents] of before) expect(assigned.get(categoryId)).toBe(cents);
});

test("an Auto-Assign that changed nothing adds no undo entry", async () => {
  await mount();
  act(() => undoState?.trackAssignBatch({ month, label: "Nothing", assignments: [] }));
  expect(undoState?.count).toBe(0);
});

test("reconnect refreshes stale accounts from the real server", async () => {
  await mount();
  let reads = 0;
  const observer = new QueryObserver(modules.query.queryClient, {
    queryKey: ["accounts"], staleTime: 0,
    queryFn: () => { reads++; return modules.api.api.get<AccountsResponse>("/api/v1/accounts"); },
  });
  const unsubscribe = observer.subscribe(() => undefined);
  try {
    await waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true));
    const account = observer.getCurrentResult().data?.accounts[0];
    if (!account) throw new Error("Missing account");
    onlineManager.setOnline(false);
    await modules.api.api.post("/api/v1/transactions", {
      accountId: account.id, amountCents: -37, date: "2026-10-04",
    });
    onlineManager.setOnline(true);
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() => expect(observer.getCurrentResult().data?.accounts.find((row) => row.id === account.id)?.balanceCents).toBe(account.balanceCents - 37));
  } finally {
    unsubscribe();
  }
});
