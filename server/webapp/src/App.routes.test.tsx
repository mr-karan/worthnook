/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterAll, afterEach, expect, test, vi } from "vitest";

import { SessionProvider } from "@/hooks/useSession";
import { App } from "./App";

vi.stubGlobal("fetch", async (input: RequestInfo | URL) => String(input) === "/api/v1/auth/status"
  ? new Response(JSON.stringify({ loginEnabled: true, setupRequired: false }), { headers: { "content-type": "application/json" } })
  : new Response(JSON.stringify({ error: "Not logged in", code: "unauthorized" }), {
    status: 401, headers: { "content-type": "application/json" },
  }));
afterEach(cleanup);
afterAll(() => vi.unstubAllGlobals());

function mount(path: string) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <SessionProvider><MemoryRouter initialEntries={[path]}><App /></MemoryRouter></SessionProvider>
  </QueryClientProvider>);
}

test("an unknown route shows a not-found page, not an overview redirect", async () => {
  mount("/unknown-link");
  expect(await screen.findByRole("heading", { level: 1, name: "Page not found" }, { timeout: 5_000 })).toBeTruthy();
  await waitFor(() => expect(document.title).toBe("Page not found · Worthnook"));
  expect(screen.getByRole("link", { name: "Skip to content" }).getAttribute("href")).toBe("#main-content");
  expect(screen.getByRole("link", { name: "Home" })).toBeTruthy();
});

test("the signed-out entry opens login without marketing", async () => {
  mount("/");
  await screen.findByRole("heading", { level: 1, name: "Log in" }, { timeout: 5_000 });
  expect(screen.getByLabelText("Username")).toBeTruthy();
  expect(screen.queryByText("Your data stays on your server.")).toBeNull();
  await waitFor(() => expect(document.title).toBe("Log in · Worthnook"));
});
