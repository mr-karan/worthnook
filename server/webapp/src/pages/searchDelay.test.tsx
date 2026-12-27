/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { authStatus, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { TransactionsPage } from "./TransactionsPage";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test("a search is sent 150 ms after the last letter, once", async () => {
  stubMatchMedia((query) => query.includes("72rem"));
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap, "GET /api/v1/payees": { payees: [] },
    "GET /api/v1/accounts": { accounts: bootstrap.accounts }, "GET /api/v1/transactions/search": { transactions: [], nextCursor: null },
  });
  renderPage("/transactions", <TransactionsPage />);
  await screen.findByText("No transactions yet.");
  vi.useFakeTimers();
  const field = screen.getByRole("searchbox");
  for (const value of ["s", "sw", "swi"]) {
    fireEvent.change(field, { target: { value } });
    await act(() => vi.advanceTimersByTimeAsync(100));
  }
  await act(() => vi.advanceTimersByTimeAsync(50));
  expect(calls.flatMap((call) => /[?&]query=([^&]*)/.exec(call.path)?.[1] ?? [])).toEqual(["swi"]);
});
