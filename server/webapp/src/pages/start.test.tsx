/** @vitest-environment jsdom */
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { App } from "@/App";
import { Toaster } from "@/components/ui/toast";
import { queryClient } from "@/lib/query";
import { SessionSync } from "@/hooks/useSession";
import { authStatus, bootstrap, deferred, mockServer, stubMatchMedia } from "@/test/harness";
import { UndoProvider } from "@/undo/UndoProvider";
import { start } from "./pages";

beforeEach(() => stubMatchMedia((query) => query.includes("1024px")));
afterEach(() => { cleanup(); queryClient.clear(); vi.unstubAllGlobals(); });

const refused = () => new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });

/** Opens the app as main.tsx does. */
async function open(pathname: string) {
  await start(queryClient, { pathname, search: "" });
  draw(pathname);
}
const draw = (pathname: string) => {
  render(
    <QueryClientProvider client={queryClient}>
      <SessionSync />
      <Toaster><UndoProvider><MemoryRouter basename="/app" initialEntries={[pathname]}><App /></MemoryRouter></UndoProvider></Toaster>
    </QueryClientProvider>,
  );
};

// First in this file: a lazy page that has been drawn once no longer waits.
test("the first render already shows the page, because a placeholder would hold it back for 300 ms", async () => {
  mockServer({ "GET /api/v1/auth/status": { ...authStatus, currencyCode: "EUR" }, "GET /api/v1/bootstrap": bootstrap });
  await start(queryClient, { pathname: "/app/overview", search: "" });
  await waitFor(() => expect(queryClient.getQueryData(["ledger", "bootstrap"])).toBeTruthy());
  draw("/app/overview");
  expect(screen.getByRole("heading", { name: "Overview" })).toBeTruthy();
  expect(document.body.textContent).toContain("€");
  expect(document.body.textContent).not.toContain("₹");
});

test.each(["/app/", "/app/overview"])("%s asks for the first figures before the sign-in answer, and shows them only after it", async (path) => {
  const status = deferred<unknown>();
  const calls = mockServer({ "GET /api/v1/auth/status": () => status.promise, "GET /api/v1/bootstrap": bootstrap });
  await open(path);
  expect(calls.map((call) => call.path)).toEqual(expect.arrayContaining(["/api/v1/bootstrap", "/api/v1/overview", "/api/v1/reports/spending-room"]));
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByText("HDFC Savings")).toBeNull();
  status.resolve(authStatus);
  expect(await screen.findByText("HDFC Savings")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Overview" })).toBeTruthy();
});

test.each([
  { setupRequired: false, first: "status", heading: "Log in" },
  { setupRequired: false, first: "refusal", heading: "Log in" },
  { setupRequired: true, first: "status", heading: /Create|Set up/ },
])("a visitor without a session lands on the right page when the $first arrives first (setup $setupRequired)", async ({ setupRequired, first, heading }) => {
  const status = deferred<unknown>(), refusal = deferred<unknown>();
  const guarded = () => refusal.promise.then(refused);
  const calls = mockServer({
    "GET /api/v1/auth/status": () => status.promise,
    "GET /api/v1/bootstrap": guarded, "GET /api/v1/overview": guarded, "GET /api/v1/reports/spending-room": guarded,
  });
  const answer = { ...authStatus, setupRequired, loggedIn: false, owner: undefined };
  await open(setupRequired ? "/app/" : "/app/overview");
  if (first === "status") status.resolve(answer); else refusal.resolve(null);
  await new Promise((done) => setTimeout(done, 50));
  status.resolve(answer);
  refusal.resolve(null);
  expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
  await new Promise((done) => setTimeout(done, 50));
  expect(screen.queryByText(/session ended/)).toBeNull();
  await waitFor(() => expect(calls.filter((call) => call.path === "/api/v1/auth/status")).toHaveLength(1));
});
