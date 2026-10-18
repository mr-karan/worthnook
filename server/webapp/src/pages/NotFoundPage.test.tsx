/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BrowserRouter, Route, Routes } from "react-router";
import { afterEach, expect, test, vi } from "vitest";

import { SessionProvider } from "@/hooks/useSession";
import { NotFoundPage } from "./NotFoundPage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
