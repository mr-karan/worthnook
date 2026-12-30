/** @vitest-environment jsdom */
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { App } from "@/App";
import { AUTH_STATUS_KEY } from "@/api/auth";
import { bootstrapKey } from "@/api/ledger";
import { Toaster } from "@/components/ui/toast";
import { SessionSync } from "@/hooks/useSession";
import { copyDate, turnOn } from "@/lib/offlineCopy";
import { queryClient } from "@/lib/query";
import { setReachable } from "@/lib/reach";
import { start } from "@/pages/pages";
import { authStatus, bootstrap, mockServer, stubMatchMedia } from "@/test/harness";
import { stubCaches, stubPasskeys } from "@/test/offline";
import { UndoProvider } from "@/undo/UndoProvider";

beforeEach(() => {
  stubMatchMedia((query) => query.includes("1024px"));
  stubCaches();
  stubPasskeys();
});
afterEach(() => { cleanup(); queryClient.clear(); setReachable(true); vi.unstubAllGlobals(); });

async function keepFigures() {
  queryClient.setQueryData(AUTH_STATUS_KEY, authStatus);
  queryClient.setQueryData(bootstrapKey, bootstrap, { updatedAt: Date.UTC(2026, 11, 6, 8, 32) });
  await turnOn(queryClient, authStatus.owner!.username);
  queryClient.clear();
}

async function open(pathname = "/app/overview") {
  await start(queryClient, { pathname, search: "" });
  render(
    <QueryClientProvider client={queryClient}>
      <SessionSync />
      <Toaster><UndoProvider><MemoryRouter basename="/app" initialEntries={[pathname]}><App /></MemoryRouter></UndoProvider></Toaster>
    </QueryClientProvider>,
  );
}

const unreachable = () => vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
const answering = (status: object = authStatus) => mockServer({ "GET /api/v1/auth/status": status, "GET /api/v1/bootstrap": bootstrap });

test("without the server, the passkey opens the kept figures, and they are replaced when it answers", async () => {
  await keepFigures();
  unreachable();
  await open();
  fireEvent.click(await screen.findByRole("button", { name: /^Open figures from/ }));
  expect(await screen.findByText("HDFC Savings")).toBeTruthy();
  expect(screen.getByText("Can’t reach the server.").parentElement!.textContent).toMatch(/Figures from .*2026.* You can only log expenses\./);

  const calls = answering();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByText("Can’t reach the server.")).toBeNull());
  await waitFor(() => expect(calls.some((call) => call.path === "/api/v1/bootstrap")).toBe(true));
});

test("without a kept copy, an unreachable server offers only another try", async () => {
  unreachable();
  await open();
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByRole("button", { name: /^Open figures/ })).toBeNull();
});

test("a session that ended elsewhere deletes the figures as soon as the server says so", async () => {
  await keepFigures();
  answering({ ...authStatus, loggedIn: false, owner: undefined });
  await open();
  await screen.findByRole("heading", { name: "Log in" });
  await waitFor(async () => expect(await copyDate()).toBeUndefined());
});

test("an unreachable server does not delete the figures", async () => {
  await keepFigures();
  unreachable();
  await open();
  await screen.findByRole("button", { name: /^Open figures from/ });
  expect(await copyDate()).toBeTruthy();
});

test("an expense logged without the server is sent when it answers, and income is not kept", async () => {
  await keepFigures();
  unreachable();
  await open();
  fireEvent.click(await screen.findByRole("button", { name: /^Open figures from/ }));
  await screen.findByText(/You can only log expenses\./);
  fireEvent.click(screen.getByRole("button", { name: "Log expense" }));
  fireEvent.change(await screen.findByRole("textbox", { name: "Amount" }), { target: { value: "340" } });
  const form = () => screen.getByRole("dialog").querySelector("form")!;
  fireEvent.click(screen.getByRole("button", { name: "In" }));
  fireEvent.submit(form());
  expect((await screen.findByRole("alert")).textContent).toContain("Can’t reach the server, so this may not be saved yet.");
  fireEvent.click(screen.getByRole("button", { name: "Out" }));
  fireEvent.submit(form());
  await screen.findByText("Kept on this device. It is sent when the server can be reached.");
  fireEvent.click(await screen.findByRole("button", { name: "1 expense waiting" }));
  await screen.findByRole("heading", { name: "Waiting to be sent" });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  const calls = mockServer({ "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap, "POST /api/v1/transactions": { transaction: {} } });
  // The page may offer its own by now, for the figures it could not load.
  fireEvent.click(within(screen.getByRole("button", { name: "1 expense waiting" }).closest<HTMLElement>("[role=status]")!).getByRole("button", { name: "Try again" }));
  await screen.findByText("1 expense sent.");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format();
  expect(calls.filter(({ method }) => method === "POST").map(({ body }) => body)).toEqual([expect.objectContaining({ amountCents: -340_00, date: today, accountId: "a-hdfc" })]);
  expect(screen.queryByText(/not sent yet|waiting/)).toBeNull();
});
