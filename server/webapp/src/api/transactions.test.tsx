/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import { useRecategorise } from "./rules";
import { useBulkSetCategory, useCreateTransaction, useTransactionPages, transactionExportPath, transactionSearchPath } from "./transactions";

describe("cursor-complete transaction search", () => {
  test("uses the server's bounded cursor endpoint with every register filter", () => {
    expect(
      transactionSearchPath(
        { startDate: "2026-01-01", endDate: "2026-01-31" },
        "cash",
        "coffee & tea",
        "opaque_cursor",
      ),
    ).toBe(
      "/api/v1/transactions/search?startDate=2026-01-01&endDate=2026-01-31&limit=200&accountId=cash&query=coffee+%26+tea&cursor=opaque_cursor",
    );
  });
  test("keeps row filters on subsequent pages while requesting totals only once", () => {
    const range = { startDate: "2026-01-01", endDate: "2026-01-31" };
    const filters = "flow=out&status=cleared&categoryId=food&categoryId=travel";
    const first = new URL(transactionSearchPath(range, "cash", "tea", null, ["tag1"], "spending", filters), "http://localhost");
    const next = new URL(transactionSearchPath(range, "cash", "tea", "opaque_cursor", ["tag1"], "spending", filters), "http://localhost");
    expect(first.searchParams.get("totals")).toBe("register");
    expect(next.searchParams.has("totals")).toBe(false);
    expect([...next.searchParams].filter(([key]) => key !== "cursor" && key !== "totals"))
      .toEqual([...first.searchParams].filter(([key]) => key !== "cursor" && key !== "totals"));
    expect(next.searchParams.getAll("categoryId")).toEqual(["food", "travel"]);
  });
  test("an account the register filters already name is sent once", () => {
    const range = { startDate: "2026-01-01", endDate: "2026-01-31" };
    const path = new URL(transactionSearchPath(range, "cash", undefined, null, [], undefined, "accountId=cash"), "http://localhost");
    expect(path.searchParams.getAll("accountId")).toEqual(["cash"]);
  });
  test("the CSV export sends the register's filters without its paging", () => {
    const range = { startDate: "2026-01-01", endDate: "2026-01-31" };
    const filters = "filterFlow=out&filterStatus=cleared&categoryId=food&categoryId=travel";
    const search = new URL(transactionSearchPath(range, "cash", "tea", null, ["tag1"], "spending", filters), "http://localhost");
    const exported = new URL(transactionExportPath(range, "cash", "tea", ["tag1"], "spending", filters), "http://localhost");
    expect(exported.pathname).toBe("/api/v1/transactions/export.csv");
    expect([...exported.searchParams])
      .toEqual([...search.searchParams].filter(([key]) => !["limit", "cursor", "totals"].includes(key)));
  });
});

afterEach(() => vi.restoreAllMocks());

function hookClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}

test("partial bulk category failure reports committed count and invalidates read models", async () => {
  const { client, wrapper } = hookClient();
  client.setQueryData(["transaction-search", "month"], { pages: [{ transactions: [{ id: "a", categoryId: null }] }], pageParams: [null] });
  client.setQueryData(["budget", "month"], { availableCents: 500 });
  vi.spyOn(api, "patch").mockImplementation((path) =>
    path.endsWith("/b") ? Promise.reject(new Error("locked")) : Promise.resolve({ transaction: { id: "a" } }));
  const { result } = renderHook(() => useBulkSetCategory(), { wrapper });
  act(() => result.current.mutate({ ids: ["a", "b"], categoryId: "food" }));
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toContain("Categorised 1 of 2 transactions");
  expect(client.getQueryState(["transaction-search", "month"])?.isInvalidated).toBe(true);
  expect(client.getQueryState(["budget", "month"])?.isInvalidated).toBe(true);
});

test("manual entry POST sends only the typed fields", async () => {
  const { wrapper } = hookClient();
  const post = vi.spyOn(api, "post").mockResolvedValue({ transaction: { id: "created" } });
  const { result } = renderHook(() => useCreateTransaction(), { wrapper });
  const body = { accountId: "cash", amountCents: -135, date: "2026-09-27" };
  await act(async () => result.current.mutateAsync(body));
  expect(post).toHaveBeenCalledWith("/api/v1/transactions", body);
});

test("loads one page and fetches the next only when asked, retrying a failed page", async () => {
  const { wrapper } = hookClient();
  const range = { startDate: "2026-01-01", endDate: "2026-01-31" };
  const requested: Array<string | null> = [];
  const get = vi.spyOn(api, "get").mockImplementation(async (path) => {
    const cursor = new URL(path, "http://localhost").searchParams.get("cursor");
    requested.push(cursor);
    if (cursor === null) return { transactions: [{ id: "a" }], nextCursor: "page2", totals: { entryCount: 2 } };
    throw new ApiError("Service unavailable", 503);
  });
  const { result } = renderHook(() => useTransactionPages(range), { wrapper });

  await waitFor(() => expect(result.current.transactions.map((row) => row.id)).toEqual(["a"]));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(requested).toEqual([null]);
  expect(result.current.hasNextPage).toBe(true);
  expect(result.current.totals).toEqual({ entryCount: 2 });

  await act(async () => { await result.current.fetchNextPage(); });
  await waitFor(() => expect(result.current.isFetchNextPageError).toBe(true));
  expect(result.current.transactions.map((row) => row.id)).toEqual(["a"]);

  get.mockImplementation(async () => ({ transactions: [{ id: "b" }], nextCursor: null }));
  await act(async () => { await result.current.fetchNextPage(); });
  await waitFor(() => expect(result.current.hasNextPage).toBe(false));
  expect(result.current.transactions.map((row) => row.id)).toEqual(["a", "b"]);
  expect(requested).toEqual([null, "page2"]);
});

test("correct-and-relearn is one PATCH carrying relearn", async () => {
  const { wrapper } = hookClient();
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: { id: "t1", payeeName: "Blinkit" }, revision: "r" });
  const { result } = renderHook(() => useRecategorise(), { wrapper });
  await act(async () => result.current.mutateAsync({ id: "t1", categoryId: "food", relearn: true }));
  expect(patch).toHaveBeenCalledWith("/api/v1/transactions/t1", { categoryId: "food", relearn: true });
});
