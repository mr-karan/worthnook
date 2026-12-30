/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { Account } from "@/lib/types";
import { authStatus, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { AccountDialog } from "./AccountDialog";

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const bank = bootstrap.accounts[0]!;
const signedIn = { "GET /api/v1/auth/status": authStatus };
const path = `/api/v1/accounts/${bank.id}`;
const show = (over: Partial<Account>) => {
  const account = { ...bank, ...over };
  renderPage("/", <AccountDialog account={account} open onOpenChange={() => undefined} />);
};
const writes = (calls: ReturnType<typeof mockServer>) => calls.filter((call) => call.method !== "GET");

test("an account at zero is archived with one question, and Undo brings it back", async () => {
  const calls = mockServer({ ...signedIn, [`PATCH ${path}`]: { account: bank, changeId: 8 }, "POST /api/v1/changes/undo": { id: 9 } });
  show({ balanceCents: 0, upcomingBalanceCents: 0 });
  fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
  const ask = within(await screen.findByRole("alertdialog", { name: "Archive HDFC Savings?" }));
  expect(writes(calls)).toEqual([]);
  fireEvent.click(ask.getByRole("button", { name: "Archive" }));
  expect(await screen.findByText("HDFC Savings archived")).toBeTruthy();
  expect(writes(calls)).toEqual([{ method: "PATCH", path, body: { archived: true } }]);
  fireEvent.click(await screen.findByRole("button", { name: /^Undo/ }));
  await waitFor(() => expect(calls.find((call) => call.path === "/api/v1/changes/undo")?.body).toEqual({ id: 8 }));
});

test("an account whose later entries leave money says how much, and takes the server's newer figure", async () => {
  const calls = mockServer({ ...signedIn, [`PATCH ${path}`]: ({ body }: { body: unknown }) => (body as { adjustmentCents: number }).adjustmentCents === -200_00
    ? { account: bank, changeId: 9 }
    : Response.json({ error: "This account still holds money.", code: "account_not_empty", adjustmentCents: -200_00 }, { status: 409 }) });
  show({ balanceCents: 0, upcomingBalanceCents: 150_00, futureCount: 1 });
  fireEvent.click(await screen.findByRole("button", { name: "Archive" }));
  const ask = within(await screen.findByRole("alertdialog", { name: "HDFC Savings is not at zero yet" }));
  expect(ask.getByText(/^It has ₹150\.00, counting 1 entry dated later\..*entry dated today that takes out ₹150\.00/)).toBeTruthy();
  fireEvent.click(ask.getByRole("button", { name: "Add the entry and archive" }));
  expect(await ask.findByText(/takes out ₹200\.00/)).toBeTruthy();
  fireEvent.click(ask.getByRole("button", { name: "Add the entry and archive" }));
  await waitFor(() => expect(writes(calls).map((call) => call.body)).toEqual([
    { archived: true, adjustmentCents: -150_00 }, { archived: true, adjustmentCents: -200_00 },
  ]));
});

test("only an account with no entries offers Delete", async () => {
  const calls = mockServer({ ...signedIn, [`DELETE ${path}`]: { deleted: true, id: bank.id, changeId: 10 } });
  show({ entryCount: 0 });
  expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Delete account" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete account" }));
  expect(await screen.findByText("HDFC Savings deleted")).toBeTruthy();
  expect(writes(calls)).toEqual([{ method: "DELETE", path, body: undefined }]);
});
