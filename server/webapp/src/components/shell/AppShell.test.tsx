/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { useLocation } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import { authStatus, bootstrap, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { NotFoundPage } from "@/pages/NotFoundPage";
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
  mockServer({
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

function openShell(route: string, matches: (query: string) => boolean = () => false) {
  stubMatchMedia(matches);
  mockServer({ "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap });
  renderPage("/*", <ThemeProvider><AppShell /></ThemeProvider>, route);
}

test("a new page is announced, but not the first one", async () => {
  openShell("/overview");
  const page = await screen.findByText("", { selector: 'p[role="status"][aria-live="polite"]' });
  fireEvent.click(await screen.findByRole("link", { name: "Bills" }));
  await waitFor(() => expect(page.textContent).toBe("Bills page"));
  fireEvent.click(screen.getByRole("link", { name: "Overview" }));
  await waitFor(() => expect(page.textContent).toBe("Overview page"));
});

function Address() {
  const { pathname, hash } = useLocation();
  return <p data-testid="address">{pathname + hash}</p>;
}

test("Skip to content moves focus and leaves the address alone", async () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus, "GET /api/v1/bootstrap": bootstrap });
  renderPage("/*", <ThemeProvider><AppShell /><Address /></ThemeProvider>, "/settings#household");
  const skip = await screen.findByRole("link", { name: "Skip to content" });
  // False when the browser is kept from following the link.
  expect(fireEvent.click(skip)).toBe(false);
  expect(document.activeElement?.id).toBe("main-content");
  expect(screen.getByTestId("address").textContent).toBe("/settings#household");
});

test("a narrow window lists the keyboard shortcuts, and F6 is one of them", async () => {
  openShell("/overview");
  fireEvent.click(await screen.findByRole("button", { name: "Open workspace menu" }));
  fireEvent.click(await screen.findByRole("button", { name: "Keyboard shortcuts" }));
  const list = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
  expect(list.textContent).toContain("F6Go to the latest message, then Tab to its Undo button");
});

test.each([[true, "scroll with the page"], [false, "stay in place"]])("on a short screen (%s) the bars %s", async (short) => {
  openShell("/overview", (query) => short && query === "(max-height: 20rem)");
  const bar = await screen.findByRole("navigation", { name: "Primary" });
  const page = document.getElementById("main-content")!.parentElement!;
  expect(page.contains(bar)).toBe(short);
  expect(page.contains(screen.getByRole("button", { name: "Open workspace menu" }))).toBe(short);
  // Messages keep clear of a bar that stays.
  expect(document.documentElement.hasAttribute("data-bottom-bar")).toBe(!short);
});

test("an unknown address leads to Overview", async () => {
  stubMatchMedia();
  mockServer({ "GET /api/v1/auth/status": authStatus });
  renderPage("/*", <NotFoundPage />, "/nowhere");
  expect((await screen.findByRole("link", { name: "Open Overview" })).getAttribute("href")).toBe("/overview");
});
