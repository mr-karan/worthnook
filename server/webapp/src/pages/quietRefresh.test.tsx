/** @vitest-environment jsdom */
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { invalidateLedger } from "@/api/ledger";
import { authStatus, bootstrap, deferred, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { TransactionsPage } from "./TransactionsPage";

let draws = 0;
vi.mock("./transactions/RegisterTable", async (load) => {
  const { RegisterTable } = await load<typeof import("./transactions/RegisterTable")>();
  return { RegisterTable: (props: Parameters<typeof RegisterTable>[0]) => { draws += 1; return <RegisterTable {...props} />; } };
});
/** Every amount a row has drawn. */
let amounts: string[] = [];
vi.mock("./transactions/registerFormat", async (load) => {
  const actual = await load<typeof import("./transactions/registerFormat")>();
  return { ...actual, splitMinorDigits: (text: string, digits: number) => { amounts.push(text); return actual.splitMinorDigits(text, digits); } };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

let client: QueryClient;
function Client() {
  client = useQueryClient();
  return null;
}
const refresh = () => void invalidateLedger(client);
/** Waits until nothing loads and the register has stopped drawing, past the 250 ms payee search timer that can draw it once more. */
async function settled() {
  for (let last = -1; last !== draws;) {
    last = draws;
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(() => new Promise((done) => setTimeout(done, 300)));
  }
}

const row = (id: string, amountCents: number) => ({
  id, accountId: "a-hdfc", categoryId: null, payeeName: "Swiggy", amountCents, date: "2026-12-05", occurredAt: null, notes: null, cleared: true, origin: "manual",
  transferAccountId: null, transferGroupId: null, recurrenceId: null, tags: [], createdAt: 1, updatedAt: 1,
});

test("a refresh that changes nothing does not draw the register again, and holds Load more until it ends", async () => {
  stubMatchMedia((query) => query.includes("72rem"));
  let gate: Promise<unknown> | undefined;
  const page = { nextCursor: "more", transactions: [row("t-1", -340_00)] };
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap, "GET /api/v1/payees": { payees: [] },
    "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "GET /api/v1/transactions/search": async () => { await gate; return page; },
  });
  renderPage("/transactions", <><Client /><TransactionsPage /></>);
  const more = await screen.findByRole<HTMLButtonElement>("button", { name: "Load more" });
  await waitFor(() => expect(more.disabled).toBe(false));
  await settled();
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

test.each([["table", "72rem"], ["list", "40rem"]])("after a save, only the row that changed is drawn again in the %s", async (_name, wide) => {
  stubMatchMedia((query) => query.includes(wide));
  let saved = false;
  mockServer({
    "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap, "GET /api/v1/payees": { payees: [] },
    "GET /api/v1/accounts": () => ({ accounts: bootstrap.accounts.map((account) => ({ ...account, balanceCents: saved ? 1_00 : 2_00 })) }),
    "GET /api/v1/transactions/search": () => ({ nextCursor: null, transactions: [row("t-1", saved ? -555_00 : -340_00), row("t-2", -777_00)] }),
  });
  renderPage("/transactions", <><Client /><TransactionsPage /></>);
  await screen.findByText(/777/);
  await settled();
  saved = true;
  amounts = [];
  refresh();
  await screen.findByText(/555/);
  await settled();
  expect(amounts).toEqual(["₹555"]);
});
