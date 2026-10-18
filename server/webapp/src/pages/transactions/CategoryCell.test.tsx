/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useState } from "react";

import { api } from "@/lib/api";
import { CategoryCell } from "./CategoryCell";
import { CategorySuggestionBatch, CategorySuggestionContext } from "@/components/CategorySuggestions";
import type { CategorySuggestion } from "@/api/ai";
vi.mock("@/undo/UndoProvider", () => ({ useUndo: () => ({ trackTxnCategory: vi.fn() }) }));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("editing a category preserves account activity and infinite register cache shapes", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const activityKey = ["transactions", "account-activity", "month"];
  const registerKey = ["transaction-search", "month"];
  const activity = { transactions: [], nextCursor: null, totals: [{ accountId: "cash", spentCents: 120, entries: 1 }] };
  const register = { pages: [{ transactions: [{ id: "txn", categoryId: null }], nextCursor: null }], pageParams: [null] };
  client.setQueryData(activityKey, activity);
  client.setQueryData(registerKey, register);
  vi.spyOn(api, "patch").mockResolvedValue({ transaction: { id: "txn", categoryId: "food" } });
  render(<QueryClientProvider client={client}>
    <CategoryCell transactionId="txn" categoryId={null} categoryName={null}
      groups={[{ group: "Daily", categories: [{ id: "food", name: "Food" }] }]} />
  </QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Uncategorised" }));
  fireEvent.click(screen.getByText("Food"));
  await waitFor(() => expect(client.getQueryState(registerKey)?.isInvalidated).toBe(true));
  expect(client.getQueryState(activityKey)?.isInvalidated).toBe(true);
  expect(client.getQueryData(activityKey)).toEqual(activity);
  expect(client.getQueryData(registerKey)).toEqual(register);
});

test("register suggestions request at most 50 visible ids and require an explicit category click", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const post = vi.spyOn(api, "post").mockResolvedValue({
    suggestions: [{ transactionId: "txn", categoryId: "food", source: "model", confidence: 0.91,
      confidenceLevel: "high", reason: "Same merchant as reviewed expenses" }],
  });
  const patch = vi.spyOn(api, "patch").mockResolvedValue({ transaction: { id: "txn", categoryId: "food" } });
  function RegisterSuggestions() {
    const [suggestions, setSuggestions] = useState<CategorySuggestion[]>([]);
    return <CategorySuggestionContext.Provider value={{
      suggestions, remove: (id) => setSuggestions((current) => current.filter((item) => item.transactionId !== id)),
    }}>
      <CategorySuggestionBatch ids={Array.from({ length: 51 }, (_, index) => index === 0 ? "txn" : `other-${index}`)}
        suggestions={suggestions} onSuggestions={setSuggestions} categoryName={() => "Food"} />
      <CategoryCell transactionId="txn" categoryId={null} categoryName={null}
        groups={[{ group: "Daily", categories: [{ id: "food", name: "Food" }] }]} />
    </CategorySuggestionContext.Provider>;
  }
  render(<QueryClientProvider client={client}><RegisterSuggestions /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Suggest categories" }));
  await waitFor(() => expect(post).toHaveBeenCalledWith("/api/v1/ai/category-suggestions", {
    transactionIds: Array.from({ length: 50 }, (_, index) => index === 0 ? "txn" : `other-${index}`),
  }));
  const chip = await screen.findByRole("button", { name: "Apply Food suggestion from Model" });
  expect(chip.getAttribute("title")).toContain("Same merchant as reviewed expenses");
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(chip);
  await waitFor(() => expect(patch).toHaveBeenCalledWith("/api/v1/transactions/txn", { categoryId: "food" }));
  expect(screen.queryByRole("button", { name: "Apply Food suggestion from Model" })).toBeNull();
});

test("apply all high-confidence uses explicit bulk category updates, including different categories", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.spyOn(api, "post").mockResolvedValue({ suggestions: [
    { transactionId: "txn-a", categoryId: "food", source: "rule", confidence: 1, confidenceLevel: "high", reason: "Rule" },
    { transactionId: "txn-b", categoryId: "travel", source: "history", confidence: 0.9, confidenceLevel: "high", reason: "History" },
    { transactionId: "txn-c", categoryId: "food", source: "model", confidence: 0.5, confidenceLevel: "medium", reason: "Possible" },
  ] });
  const patch = vi.spyOn(api, "patch").mockResolvedValue({});
  function Batch() {
    const [suggestions, setSuggestions] = useState<CategorySuggestion[]>([]);
    return <CategorySuggestionBatch ids={["txn-a", "txn-b", "txn-c"]} suggestions={suggestions}
      onSuggestions={setSuggestions} categoryName={(id) => id === "food" ? "Food" : "Travel"} />;
  }
  render(<QueryClientProvider client={client}><Batch /></QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Suggest categories" }));
  const bulk = await screen.findByRole("button", { name: "Apply all high-confidence (2)" });
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(bulk);
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  expect(patch).toHaveBeenCalledWith("/api/v1/transactions/txn-a", { categoryId: "food" });
  expect(patch).toHaveBeenCalledWith("/api/v1/transactions/txn-b", { categoryId: "travel" });
  expect(patch).not.toHaveBeenCalledWith("/api/v1/transactions/txn-c", expect.anything());
});
