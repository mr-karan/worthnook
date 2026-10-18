/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { SessionProvider } from "@/hooks/useSession";
import { createToastManager, Toaster } from "@/components/ui/toast";
import { AppShell } from "./AppShell";
import { SINGLE_KEY_SHORTCUTS_STORAGE } from "./shortcuts";
import { ThemeProvider } from "./ThemeProvider";

const transport = vi.hoisted(() => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
});

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  class StillObserver { observe() {} unobserve() {} disconnect() {} }
  vi.stubGlobal("ResizeObserver", StillObserver);
});

const UI_WAIT = { timeout: 10_000 };
const store = new Map<string, string>();
let desktop = true;
let osDark = false;
let themeChanges: EventTarget;
beforeEach(() => {
  store.clear();
  desktop = true;
  osDark = false;
  themeChanges = new EventTarget();
  Object.defineProperty(themeChanges, "matches", { get: () => osDark });
  vi.stubGlobal("localStorage", {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => { store.delete(key); },
    setItem: (key: string, value: string) => { store.set(key, value); },
  } satisfies Storage);
  vi.stubGlobal("matchMedia", (query: string) => query === "(prefers-color-scheme: dark)"
    ? Object.assign(themeChanges, { media: query, onchange: null, addListener: () => {}, removeListener: () => {} })
    : ({
      matches: desktop && query === "(min-width: 1024px)", media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => true,
    } satisfies MediaQueryList));
  transport.mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input);
    const body = path === "/api/v1/users/me"
      ? { user: { id: "dev", name: "Dev", username: "dev" } }
      : { error: "Unavailable", code: "unavailable" };
    return new Response(JSON.stringify(body), {
      status: path === "/api/v1/users/me" ? 200 : 503,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

async function mountShell() {
  const manager = createToastManager();
  await act(async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider><ThemeProvider><Toaster toastManager={manager}><MemoryRouter initialEntries={["/overview"]}>
        <Routes><Route element={<AppShell />}>
          <Route path="overview" element={<p>Overview body</p>} />
        </Route></Routes>
      </MemoryRouter></Toaster></ThemeProvider></SessionProvider>
    </QueryClientProvider>);
  });
  await screen.findByText("Overview body", {}, UI_WAIT);
  return manager;
}

test("N opens Quick Add, including while a toast is showing", async () => {
  const manager = await mountShell();
  expect(screen.queryByRole("heading", { name: "Log expense" })).toBeNull();
  act(() => { manager.add({ title: "Transaction deleted" }); });
  expect(await screen.findByText("Transaction deleted", {}, UI_WAIT)).toBeTruthy();
  fireEvent.keyDown(window, { key: "n" });
  expect(await screen.findByRole("heading", { name: "Log expense" }, UI_WAIT)).toBeTruthy();
}, 15_000);

test("single keys stay quiet inside a dialog and after the person disables them", async () => {
  await mountShell();
  fireEvent.keyDown(window, { key: "?" });
  expect(await screen.findByRole("heading", { name: "Keyboard shortcuts" }, UI_WAIT)).toBeTruthy();
  fireEvent.keyDown(window, { key: "n" });
  expect(screen.queryByRole("heading", { name: "Log expense" })).toBeNull();

  fireEvent.click(screen.getByRole("switch", { name: "Single-key shortcuts" }));
  expect(store.get(SINGLE_KEY_SHORTCUTS_STORAGE)).toBe("0");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Keyboard shortcuts" })).toBeNull(), UI_WAIT);
  fireEvent.keyDown(window, { key: "n" });
  expect(screen.queryByRole("heading", { name: "Log expense" })).toBeNull();
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  expect(await screen.findByPlaceholderText("Search transactions or jump to a page", {}, UI_WAIT)).toBeTruthy();
}, 15_000);

test("Off survives blocked storage reads and writes in the live shell", async () => {
  const blocked = () => { throw new DOMException("Storage blocked", "SecurityError"); };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked, removeItem: blocked });
  await mountShell();
  fireEvent.keyDown(window, { key: "?" });
  fireEvent.click(await screen.findByRole("switch", { name: "Single-key shortcuts" }, UI_WAIT));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Keyboard shortcuts" })).toBeNull(), UI_WAIT);
  fireEvent.keyDown(window, { key: "n" });
  fireEvent.keyDown(window, { key: "/" });
  expect(screen.queryByRole("heading", { name: "Log expense" })).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  expect(await screen.findByPlaceholderText("Search transactions or jump to a page", {}, UI_WAIT)).toBeTruthy();
}, 15_000);

test("mobile follows OS changes while the workspace menu stays closed", async () => {
  desktop = false;
  await mountShell();
  expect(screen.getByRole("navigation", { name: "Primary" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Worthnook" })).toBeNull();
  act(() => { osDark = true; themeChanges.dispatchEvent(new Event("change")); });
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  expect(screen.queryByRole("heading", { name: "Worthnook" })).toBeNull();
});

test("a saved mobile theme overrides the OS without opening the menu", async () => {
  desktop = false;
  store.set("worthnook_theme", "light");
  await mountShell();
  act(() => { osDark = true; themeChanges.dispatchEvent(new Event("change")); });
  expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  expect(screen.queryByRole("heading", { name: "Worthnook" })).toBeNull();
});

test("the signed-in shell has a skip link to the page content", async () => {
  await mountShell();
  expect(screen.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe("#main-content");
  expect(document.getElementById("main-content")?.tagName).toBe("MAIN");
});

test("⌘J and the top bar button open and close the assistant beside the page", async () => {
  await mountShell();
  const toggle = screen.getByRole("button", { name: "Assistant" });
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  fireEvent.keyDown(window, { key: "j", metaKey: true });
  expect(await screen.findByRole("complementary", { name: "Assistant" }, UI_WAIT)).toBeTruthy();
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("Overview body")).toBeTruthy();
  fireEvent.keyDown(window, { key: "j", ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole("complementary", { name: "Assistant" })).toBeNull(), UI_WAIT);
  fireEvent.click(toggle);
  expect(await screen.findByRole("complementary", { name: "Assistant" }, UI_WAIT)).toBeTruthy();
}, 15_000);
