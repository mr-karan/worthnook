/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BrowserRouter, Route, Routes } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import { SessionProvider } from "@/hooks/useSession";
import { NotFoundPage } from "./NotFoundPage";

const session = vi.hoisted(() => ({ signedIn: false }));
vi.mock("@/hooks/useSession", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/hooks/useSession")>(),
  useSignedIn: () => session.signedIn,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  session.signedIn = false;
  window.history.replaceState(null, "", "/");
});

test("unknown addresses retain the application prefix and navigation actions", () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  window.history.replaceState(null, "", "/app/no-such-page?source=link");
  render(<QueryClientProvider client={new QueryClient()}><SessionProvider>
    <BrowserRouter basename="/app"><Routes>
    <Route path="*" element={<NotFoundPage />} />
    <Route path="/" element={<h1>Home page</h1>} />
  </Routes></BrowserRouter></SessionProvider></QueryClientProvider>);

  expect(screen.getByText("/app/no-such-page").tagName).toBe("CODE");
  expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  const home = screen.getByRole("link", { name: "Home" });
  expect(home.getAttribute("href")).toBe("/app");
  fireEvent.click(home);
  expect(screen.getByRole("heading", { name: "Home page" })).toBeTruthy();
});

test("a signed-in person goes to Activity, by the name the menu uses", () => {
  session.signedIn = true;
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  window.history.replaceState(null, "", "/app/no-such-page");
  render(<QueryClientProvider client={new QueryClient()}><SessionProvider>
    <BrowserRouter basename="/app"><Routes>
    <Route path="*" element={<NotFoundPage />} />
  </Routes></BrowserRouter></SessionProvider></QueryClientProvider>);

  const activity = screen.getByRole("link", { name: "Open Activity" });
  expect(activity.getAttribute("href")).toBe("/app/transactions");
  expect(screen.queryByText("Open ledger")).toBeNull();
});
