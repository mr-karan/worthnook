/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Capture } from "@/api/captures";
import { Toaster } from "@/components/ui/toast";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { UnreadCapturesLine } from "./UnreadCaptures";

const boundary = vi.hoisted(() => ({
  get: vi.fn<(path: string) => Promise<unknown>>(),
  post: vi.fn<(path: string, body: unknown) => Promise<unknown>>(),
  captures: [] as Capture[],
}));
vi.mock("./registerFormat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./registerFormat")>()),
  useHouseholdTimeZone: () => "Asia/Kolkata",
}));
vi.mock("@/lib/api", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api")>();
  return { ...original, api: { ...original.api, get: boundary.get, post: boundary.post } };
});

const account = {
  id: "hdfc", name: "HDFC Savings", kind: "checking", openingBalanceCents: 0, reconciledBalanceCents: null,
  reconciledAt: null, balanceCents: 0, currencyCode: "INR", balancePlanCents: 0, onBudget: true, archived: false,
  sortOrder: 1, ownerUserId: null, statementDay: null, paymentDueDay: null,
};

function capture(id: string, patch: Partial<Capture> = {}): Capture {
  return {
    id, sender: "HDFCBK", body: `Rs.${id} debited`, receivedAt: 1_760_000_000_000, status: "unreadable",
    draft: { amountCents: 25_000, isIncome: false, date: "2026-10-02", accountId: "hdfc", payee: "Swiggy", categoryId: null },
    parseError: "The message names no account.", transactionId: null, updatedAt: 1_760_000_000_000, ...patch,
  };
}

beforeEach(() => {
  setActiveCurrencyMetadata("INR", 2);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  boundary.get.mockImplementation(async (path) => {
    const url = new URL(path, "https://worthnook.invalid");
    if (url.pathname === "/api/v1/captures") return { captures: boundary.captures, nextCursor: null };
    if (url.pathname === "/api/v1/accounts") return { accounts: [account] };
    if (url.pathname === "/api/v1/categories") return { categories: [] };
    if (url.pathname === "/api/v1/category-groups") return { groups: [] };
    if (url.pathname === "/api/v1/payees") return { payees: [], truncated: false };
    if (url.pathname === "/api/v1/tags") return { tags: [] };
    throw new Error(`Unexpected GET ${url.pathname}`);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  boundary.get.mockReset();
  boundary.post.mockReset();
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}><Toaster><MemoryRouter><UnreadCapturesLine enabled /></MemoryRouter></Toaster></QueryClientProvider>,
  );
}

test("shows nothing while every bank message was booked", async () => {
  boundary.captures = [];
  const view = mount();
  await waitFor(() => expect(boundary.get).toHaveBeenCalledWith("/api/v1/captures?limit=200"));
  expect(view.container.textContent).toBe("");
});

test("several messages open one after another: Delete message removes one, the next is added from its draft", async () => {
  boundary.captures = [capture("first"), capture("second", { parseError: null, status: "pending",
    draft: { amountCents: 0, isIncome: false, date: "2026-10-03", accountId: "hdfc", payee: null, categoryId: null } })];
  boundary.post.mockImplementation(async (path) => path.endsWith("/confirm")
    ? { capture: { ...boundary.captures[1], status: "confirmed" }, transaction: { id: "booked" } }
    : { deleted: true });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Add them" }));
  expect(screen.getByText(/2 bank messages could not be read/)).toBeTruthy();

  expect(await screen.findByText(/Message 1 of 2/)).toBeTruthy();
  expect(screen.getByText("Rs.first debited")).toBeTruthy();
  expect(screen.getByText("The message names no account.")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Amount").value).toBe("250.00");
  fireEvent.click(screen.getByRole("button", { name: "Delete message" }));
  await waitFor(() => expect(boundary.post).toHaveBeenCalledWith("/api/v1/captures/first/dismiss", {}));

  expect(await screen.findByText(/Message 2 of 2/)).toBeTruthy();
  expect(screen.getByText("Rs.second debited")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Amount").value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  expect(await screen.findByText("Enter an amount.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "99" } });
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  await waitFor(() => expect(boundary.post).toHaveBeenCalledWith("/api/v1/captures/second/confirm",
    { accountId: "hdfc", amountCents: -9_900, date: "2026-10-03" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add bank message" })).toBeNull());
});

test("a message with no draft date starts on the household date the bank sent it", async () => {
  boundary.captures = [capture("first", { draft: null, receivedAt: Date.UTC(2026, 9, 24, 20, 0) })];
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Add it" }));
  await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Date").value).toBe("2026-10-25"));
});
