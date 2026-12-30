/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { authStatus, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { LoginPage } from "./LoginPage";
import { ResetPasswordPage } from "./ResetPasswordPage";
import { SettingsPage } from "./SettingsPage";
import { TransactionsPage } from "./TransactionsPage";

beforeEach(() => stubMatchMedia());
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const priya = { id: "p", username: "priya", name: "Priya", role: "owner", passkeyCount: 0, hasPassword: true };
const arjun = { ...priya, id: "a", username: "arjun", name: "Arjun", role: "member" };
const members = "/api/v1/auth/members";
const signedIn = { ...authStatus, user: priya, authenticated: true, hasPassword: true };
const click = async (name: string | RegExp) => { fireEvent.click(await screen.findByRole("button", { name })); };
const fill = (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };

test("an owner makes a reset link for a member, with their password if they logged in long ago", async () => {
  const url = "https://home.example/app/reset#secret";
  const calls = mockServer({
    "GET /api/v1/auth/status": signedIn,
    ["GET " + members]: { members: [priya, arjun, { ...arjun, id: "n", name: "Neha", role: "owner" }], invites: [] },
    [`POST ${members}/a/password-reset`]: ({ body }: { body: unknown }) => (body as { currentPassword?: string }).currentPassword
      ? { userId: "a", expiresAt: 0, url } : Response.json({ error: "Log in again.", code: "reauth_required" }, { status: 403 }),
  });
  renderPage("/settings", <SettingsPage />, "/settings#household");
  await click("Create reset link for Arjun");
  expect(screen.queryByRole("button", { name: /reset link for (Priya|Neha)/ })).toBeNull();
  fireEvent.change(await screen.findByLabelText("Confirm current password"), { target: { value: "fixture password" } });
  await click("Create reset link");
  expect(await screen.findByText(url)).toBeTruthy();
  expect(screen.getByText(/Send this link to Arjun privately/)).toBeTruthy();
  expect(calls.filter(call => call.method === "POST").map(call => call.body)).toEqual([{}, { currentPassword: "fixture password" }]);
});

test("a reset link sets a new password and leads to the login", async () => {
  const calls = mockServer({
    "GET /api/v1/auth/status": { ...authStatus, loggedIn: false, owner: undefined },
    "POST /api/v1/auth/password-reset/check": { valid: true, name: "Arjun", username: "arjun" },
    "POST /api/v1/auth/password-reset": { username: "arjun", recoveryCodes: ["fixture-code-1", "fixture-code-2"] },
  });
  renderPage("*", <Routes><Route path="/reset" element={<ResetPasswordPage />} /><Route path="/login" element={<LoginPage />} /></Routes>, "/reset#secret");
  await screen.findByLabelText("New password");
  fill("New password", "another password");
  await click("Save password");
  expect(await screen.findByText("Type the password again.")).toBeTruthy();
  fill("Confirm new password", "another password");
  await click("Save password");
  expect(await screen.findByRole("heading", { name: "Your password is changed" })).toBeTruthy();
  expect(screen.getByText("fixture-code-1")).toBeTruthy();
  // The token travels in the body only.
  expect(calls.filter(call => call.method === "POST")).toEqual([
    { method: "POST", path: "/api/v1/auth/password-reset/check", body: { token: "secret" } },
    { method: "POST", path: "/api/v1/auth/password-reset", body: { token: "secret", newPassword: "another password" } },
  ]);
  fireEvent.click(screen.getByRole("link", { name: "Log in" }));
  expect((await screen.findByLabelText<HTMLInputElement>("Username")).value).toBe("arjun");
  expect(screen.getByText("No recovery code? Ask the household owner for a reset link.")).toBeTruthy();
});

test("a reset link that no longer works says why", async () => {
  mockServer({ "POST /api/v1/auth/password-reset/check": { valid: false, reason: "expired", message: "This reset link has expired. Ask for a new one." } });
  renderPage("/reset", <ResetPasswordPage />, "/reset#old");
  expect(await screen.findByText("This reset link has expired. Ask for a new one.")).toBeTruthy();
  expect(screen.queryByLabelText("New password")).toBeNull();
});

test("a member sees the household's month start and timezone, and cannot change them", async () => {
  mockServer({ "GET /api/v1/auth/status": { ...signedIn, user: arjun, salaryDay: 25 } });
  renderPage("/settings", <SettingsPage />);
  expect(await screen.findByText(/Only an owner can change them/)).toBeTruthy();
  expect(screen.getByText("Day 25")).toBeTruthy();
  expect(screen.getByText("Asia/Kolkata")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

test("signed-in devices can be signed out one by one or all but this one", async () => {
  const at = Date.UTC(2026, 11, 3, 12);
  const calls = mockServer({
    "GET /api/v1/auth/status": signedIn,
    "GET /api/v1/auth/passkeys": { passkeys: [] },
    "GET /api/v1/auth/sessions": { sessions: [
      { id: "here", device: "Firefox on Linux", createdAt: at, lastUsedAt: at, current: true },
      { id: "phone", device: "Chrome on Android", createdAt: at, lastUsedAt: at, current: false },
    ] },
    "DELETE /api/v1/auth/sessions/phone": {}, "DELETE /api/v1/auth/sessions": {},
  });
  renderPage("/settings", <SettingsPage />, "/settings#security");
  expect(await screen.findByText("This device")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Log out Firefox/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^Log out Chrome on Android/ }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Log out" }));
  await waitFor(() => expect(calls.some(call => call.method === "DELETE" && call.path === "/api/v1/auth/sessions/phone")).toBe(true));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  await click("Log out all other devices");
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Log out" }));
  await waitFor(() => expect(calls.some(call => call.method === "DELETE" && call.path === "/api/v1/auth/sessions")).toBe(true));
});

const row = { id: "t-1", accountId: "a-hdfc", categoryId: "c-food", payeeName: "Bookshop", amountCents: -300_00, date: "2026-12-05", occurredAt: null, notes: null,
  cleared: true, origin: "manual", transferAccountId: null, transferGroupId: null, recurrenceId: null, tags: [], createdAt: 0, updatedAt: 0 };
function activity(people: object[], who: object = {}) {
  return mockServer({
    "GET /api/v1/auth/status": signedIn, "GET /api/v1/bootstrap": bootstrap, "GET /api/v1/accounts": { accounts: bootstrap.accounts },
    "GET /api/v1/tags": { tags: [] }, "GET /api/v1/payees": { payees: [] }, ["GET " + members]: { members: people },
    "GET /api/v1/transactions/search": { transactions: [row], nextCursor: null },
    "GET /api/v1/transactions/t-1": { transaction: { ...row, ...who }, addedBy: null },
  });
}

test("Activity filters by who logged an entry once two people share the ledger", async () => {
  const calls = activity([priya, arjun]);
  renderPage("/transactions", <TransactionsPage />, "/transactions?by=a");
  expect(await screen.findByText("Logged by: Arjun")).toBeTruthy();
  expect(calls.some(call => call.path.startsWith("/api/v1/transactions/search") && new URLSearchParams(call.path.split("?")[1]).get("createdBy") === "a")).toBe(true);
  await click(/^Filter\s*1/);
  expect(await screen.findByText("Logged by")).toBeTruthy();
});

test("one person alone has no filter for who logged an entry", async () => {
  activity([priya]);
  renderPage("/transactions", <TransactionsPage />);
  await screen.findAllByText("Bookshop");
  await click("Filter");
  expect(await screen.findByText("Payee")).toBeTruthy();
  expect(screen.queryByText("Logged by")).toBeNull();
});

test.each([
  [{ createdByUserId: "a", createdByName: "Arjun" }, "Logged by Arjun."],
  [{ createdByUserId: "p", createdByName: "Priya" }, "Logged by you."],
  [{ createdByUserId: "gone", createdByName: null }, "Logged by someone who has left the household."],
  [{ createdByUserId: "a", createdByName: "Arjun", origin: "recurrence" }, "Booked from a bill. Logged by Arjun."],
  [{ createdByUserId: null, createdByName: null }, "Typed in, imported or added by a connected app."],
])("the details say who logged an entry (%j)", async (who, text) => {
  activity([priya, arjun], who);
  renderPage("/transactions", <TransactionsPage />, "/transactions?transaction=t-1");
  await click("Details");
  expect(await screen.findByText(text)).toBeTruthy();
});
