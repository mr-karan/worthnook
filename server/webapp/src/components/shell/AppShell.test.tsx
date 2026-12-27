/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { authStatus, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { AppShell } from "./AppShell";
import { ThemeProvider } from "./ThemeProvider";

// React keeps the setTimeout it finds when it loads, so its wait before revealing a suspended tree can be held here.
const timers = vi.hoisted(() => {
  const state = { hold: false };
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms = 0) => real(run, state.hold && ms > 50 ? 60_000 : ms)) as typeof setTimeout;
  return state;
});

afterEach(() => { cleanup(); timers.hold = false; vi.unstubAllGlobals(); });

test.each([true, false])("navigation uses launch balances and keeps logging available without AI (desktop %s)", async (desktop) => {
  stubMatchMedia((query) => desktop && query.includes("1024px"));
  const calls = mockServer({
    "GET /api/v1/auth/status": { ...authStatus, aiEnabled: false },
    "GET /api/v1/bootstrap": { ...bootstrap, settings: { ...bootstrap.settings, aiEnabled: false } },
  });
  renderPage("/overview", <ThemeProvider><AppShell /></ThemeProvider>);
  await screen.findByRole("button", { name: "Log expense" });
  expect(screen.queryByRole("button", { name: "Assistant" })).toBeNull();
  if (!desktop) fireEvent.click(screen.getByRole("button", { name: "Open workspace menu" }));
  const card = await screen.findByRole("link", { name: /Amex.*₹3,000 owed/ });
  expect(card.getAttribute("href")).toContain("accounts=a-card");
  expect(screen.getByRole("link", { name: /HDFC Savings.*₹40,000/ })).toBeTruthy();
  expect(calls.map((c) => c.path)).not.toContain("/api/v1/accounts");
});

test("the first Log expense opens without React's reveal delay", async () => {
  stubMatchMedia((query) => query.includes("1024px"));
  mockServer({
    "GET /api/v1/auth/status": { ...authStatus, aiEnabled: false },
    "GET /api/v1/bootstrap": bootstrap,
    "GET /api/v1/payees": { payees: [] },
  });
  timers.hold = true;
  renderPage("/overview", <ThemeProvider><AppShell /></ThemeProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Log expense" }));
  expect(await screen.findByRole("dialog", { name: "Log expense" })).toBeTruthy();
});
