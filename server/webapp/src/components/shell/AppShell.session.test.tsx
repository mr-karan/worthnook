/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";

import { SessionProvider } from "@/hooks/useSession";
import { api } from "@/lib/api";
import { LoginPage } from "@/pages/LoginPage";
import { AppShell } from "./AppShell";
import { ThemeProvider } from "./ThemeProvider";

const transport = vi.hoisted(() => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
});
let signedIn = true;
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  signedIn = true;
  transport.mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/v1/users/me") return signedIn
      ? json({ user: { id: "dev", name: "Dev", username: "dev" } })
      : json({ error: "Not logged in", code: "unauthorized" }, 401);
    if (path === "/api/v1/auth/status") return json({ loginEnabled: true, setupRequired: false });
    if (path === "/api/v1/session-probe") return json({ error: "Session ended", code: "unauthorized" }, 401);
    return json({ error: "Unavailable", code: "unavailable" }, 503);
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => true,
  } satisfies MediaQueryList));
});
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

function Probe() {
  const { pathname, search, state } = useLocation();
  return <>
    <output data-testid="location">{pathname}{search} {JSON.stringify(state)}</output>
    <button onClick={() => { void api.get("/api/v1/session-probe").catch(() => {}); }}>Check session</button>
  </>;
}

function mount() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <SessionProvider><ThemeProvider><MemoryRouter initialEntries={["/transactions?q=coffee"]}>
      <Probe />
      <Routes>
        <Route element={<AppShell />}><Route path="transactions" element={<p>Activity body</p>} /></Route>
        <Route path="login" element={<LoginPage />} />
      </Routes>
    </MemoryRouter></ThemeProvider></SessionProvider>
  </QueryClientProvider>);
}

test("a gated 401 explains the expired session and preserves the return route", async () => {
  mount();
  await screen.findByText("Activity body");
  fireEvent.click(screen.getByRole("button", { name: "Check session" }));
  expect(await screen.findByText("Your session ended. Log in again.")).toBeTruthy();
  await waitFor(() => expect(screen.getByTestId("location").textContent)
    .toBe('/login {"from":"/transactions?q=coffee","expired":true}'));
});

test("a signed-out visit redirects without an expired-session warning", async () => {
  signedIn = false;
  mount();
  await screen.findByLabelText("Username");
  expect(screen.queryByText("Your session ended. Log in again.")).toBeNull();
  expect(screen.getByTestId("location").textContent)
    .toBe('/login {"from":"/transactions?q=coffee","expired":false}');
});

test("the shell and its scroll area are positioned, so an sr-only label in a row cannot grow the page", async () => {
  mount();
  await screen.findByText("Activity body");
  const main = document.getElementById("main-content");
  expect(main?.classList.contains("relative")).toBe(true);
  expect(main?.parentElement?.closest(".overflow-hidden")?.classList.contains("relative")).toBe(true);
});
