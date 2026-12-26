/** @vitest-environment jsdom */
import { useQueryClient } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { invalidateLedger } from "@/api/ledger";
import { authStatus, bootstrap, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { TransactionsPage } from "./TransactionsPage";

let draws = 0;
vi.mock("./transactions/RegisterTable", () => ({ RegisterTable: () => { draws += 1; return null; } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

let refresh = () => {};
function Refresh() {
  const client = useQueryClient();
  refresh = () => void invalidateLedger(client);
  return null;
}

test("a refresh that changes nothing does not draw the register again, and holds Load more until it ends", async () => {
  stubMatchMedia((query) => query.includes("72rem"));
  let gate: Promise<unknown> | undefined;
  const page = { nextCursor: "more", transactions: [
    { id: "t-1", accountId: "a-hdfc", categoryId: null, payeeName: "Swiggy", amountCents: -340_00, date: "2026-12-05", occurredAt: null, notes: null, cleared: true, origin: "manual",
      transferAccountId: null, transferGroupId: null, recurrenceId: null, createdAt: 1, updatedAt: 1 },
  ] };
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap, "GET /api/v1/payees": { payees: [] },
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "GET /api/v1/transactions/search": async () => { await gate; return page; },
  });
  renderPage("/transactions", <><Refresh /><TransactionsPage /></>);
  const more = await screen.findByRole<HTMLButtonElement>("button", { name: "Load more" });
  await waitFor(() => expect(more.disabled).toBe(false));
  await act(() => new Promise((done) => setTimeout(done, 50)));
  const before = draws, asked = calls.length;
  const answer = deferred<unknown>();
  gate = answer.promise;
  refresh();
  await waitFor(() => expect(more.disabled).toBe(true));
  answer.resolve(null);
  await waitFor(() => expect(more.disabled).toBe(false));
  expect(calls.length).toBeGreaterThan(asked);
  expect(draws).toBe(before);
});
