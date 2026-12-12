/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { authStatus, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { AppShell } from "./AppShell";
import { ThemeProvider } from "./ThemeProvider";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
  const card = await screen.findByRole("link", { name: /Amex.*₹3,000.00 owed/ });
  expect(card.getAttribute("href")).toContain("accounts=a-card");
  expect(screen.getByRole("link", { name: /HDFC Savings.*₹40,000.00/ })).toBeTruthy();
  expect(calls.map((c) => c.path)).not.toContain("/api/v1/accounts");
});
