/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { SessionProvider } from "@/hooks/useSession";
import { MobileBottomBar, MobileTopBar } from "./MobileNav";
import { ThemeProvider } from "./ThemeProvider";

vi.mock("@/api/standing", () => ({ useStanding: () => ({ data: undefined }) }));

const transport = vi.hoisted(() => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
});

let accountRead: () => Promise<Response>;
let reads = 0;
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  reads = 0;
  accountRead = async () => json({ accounts: [] });
  transport.mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/v1/users/me") return json({ user: { id: "dev", name: "Dev", username: "dev" } });
    if (path === "/api/v1/accounts") { reads += 1; return accountRead(); }
    throw new Error(`Unexpected fetch: ${path}`);
  });
});
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

async function openMenu() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <SessionProvider><ThemeProvider><MemoryRouter>
      <MobileTopBar onOpenAddAccount={() => {}} onOpenPalette={() => {}} onOpenQuickAdd={() => {}} onOpenAssistant={() => {}} />
    </MemoryRouter></ThemeProvider></SessionProvider>
  </QueryClientProvider>);
  await waitFor(() => expect(reads).toBe(1));
  fireEvent.click(screen.getByRole("button", { name: "Open workspace menu" }));
}

test("pending accounts show loading, not an empty result", async () => {
  let answer: ((value: Response) => void) | undefined;
  accountRead = () => new Promise<Response>((resolve) => { answer = resolve; });
  await openMenu();
  expect(screen.getByText("Loading accounts…")).toBeTruthy();
  expect(screen.queryByText("No active accounts")).toBeNull();
  answer?.(json({ accounts: [] }));
  expect(await screen.findByText("No active accounts")).toBeTruthy();
});

test("a failed read stays distinct from empty and Retry reads again", async () => {
  accountRead = async () => json({ error: "Unavailable", code: "unavailable" }, 503);
  await openMenu();
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("No active accounts")).toBeNull();
  accountRead = async () => json({ accounts: [] });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No active accounts")).toBeTruthy();
  expect(reads).toBe(2);
});

test("an empty successful read keeps Accounts and Add account reachable", async () => {
  await openMenu();
  expect(await screen.findByText("No active accounts")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Accounts" }).getAttribute("href")).toBe("/accounts");
  expect(screen.getByRole("button", { name: "Add account" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Settings" })).toBeTruthy();
});

test("the bottom overlay inset is active only while the phone bar is mounted", () => {
  const view = render(<MemoryRouter><MobileBottomBar /></MemoryRouter>);
  expect(document.documentElement.hasAttribute("data-bottom-bar")).toBe(true);
  view.unmount();
  expect(document.documentElement.hasAttribute("data-bottom-bar")).toBe(false);
});
