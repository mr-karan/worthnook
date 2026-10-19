/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { SessionProvider } from "@/hooks/useSession";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { LoginPage } from "./LoginPage";
import { SetupPage } from "./SetupPage";

const server = vi.hoisted(() => ({
  setupRequired: true,
  requests: [] as { path: string; body: unknown; hashAtRequest: string }[],
  setupAnswer: "created" as "created" | "lost" | "claimed" | "bad_username",
}));

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  server.setupRequired = true;
  server.requests = [];
  server.setupAnswer = "created";
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    server.requests.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, hashAtRequest: window.location.hash });
    if (path === "/api/v1/users/me") return json({ error: "Not logged in.", code: "unauthorized" }, 401);
    if (path === "/api/v1/auth/status") return json({ loginEnabled: !server.setupRequired, setupRequired: server.setupRequired });
    if (path === "/api/v1/auth/setup") {
      switch (server.setupAnswer) {
        case "created":
          server.setupRequired = false;
          return json({ user: { id: "u1", name: "Asha K", username: "owner" } }, 201);
        case "lost":
          server.setupRequired = false;
          throw new TypeError("Failed to fetch");
        case "claimed":
          return json({ error: "This Worthnook already has an admin. Log in instead.", code: "setup_complete" }, 409);
        case "bad_username":
          return json({ error: "A username uses only a to z, 0 to 9, dot, underscore and hyphen.", code: "invalid_login", field: "username" }, 400);
      }
    }
    if (path === "/api/v1/auth/login") return json({ user: { id: "u1", name: "Asha K", username: "owner" } });
    throw new Error(`Unexpected fetch: ${path}`);
  }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

function LoginWithState() {
  const location = useLocation();
  return <><LoginPage /><p>Handed username: {String((location.state as { username?: string } | null)?.username)}</p></>;
}

function mount() {
  window.history.replaceState(null, "", "/app/setup");
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={["/setup"]}>
          <Routes>
            <Route path="/setup" element={<SetupPage />} />
            <Route path="/login" element={<LoginWithState />} />
            <Route path="/overview" element={<p>Overview page</p>} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

function fill({ username = " Owner ", name = " Asha K ", password = "first admin pass", confirmation = password }: {
  username?: string; name?: string; password?: string; confirmation?: string;
} = {}) {
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: username } });
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: confirmation } });
}

function setupRequests() {
  return server.requests.filter((request) => request.path === "/api/v1/auth/setup");
}

test("setup creates the admin once, logs in normally and opens Overview", async () => {
  mount();
  await screen.findByLabelText("Username");
  await expectNoSeriousAxeViolations(document.body);
  fill();
  const submit = screen.getByRole("button", { name: "Create admin" });
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(await screen.findByText("Overview page")).toBeTruthy();
  expect(setupRequests().map((request) => request.body)).toEqual([{ username: "Owner", name: "Asha K", password: "first admin pass" }]);
  expect(server.requests.filter((request) => request.path === "/api/v1/auth/login").map((request) => request.body))
    .toEqual([{ username: "Owner", password: "first admin pass" }]);
});

test("a lost answer reads the status and offers login instead of sending the claim again", async () => {
  server.setupAnswer = "lost";
  mount();
  await screen.findByLabelText("Username");
  fill();
  fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
  const status = await screen.findByRole("status");
  expect(within(status).getByText("This Worthnook already has an admin.")).toBeTruthy();
  expect(within(status).getByText("If you just set it up, log in as Owner. Otherwise ask the admin for an account.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  expect(await screen.findByText("Handed username: Owner")).toBeTruthy();
  expect(setupRequests()).toHaveLength(1);
});

test("a claimed install answers a late claim with login, not an error", async () => {
  server.setupAnswer = "claimed";
  mount();
  await screen.findByLabelText("Username");
  fill();
  fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
  expect(await screen.findByText("If you just set it up, log in as Owner. Otherwise ask the admin for an account.")).toBeTruthy();
  expect(setupRequests()).toHaveLength(1);
});

test("a field the server refuses is shown on that field", async () => {
  server.setupAnswer = "bad_username";
  mount();
  await screen.findByLabelText("Username");
  fill();
  fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
  expect(await screen.findByText("A username uses only a to z, 0 to 9, dot, underscore and hyphen.")).toBeTruthy();
  expect(screen.getByLabelText("Username").getAttribute("aria-describedby")).toBe("setup-username-help setup-username-saved setup-username-error");
});

// A maxLength cut a pasted 5,000-character password to 128 without a word, and login then refused the paste.
test("over-long values are refused with the server's limits, never cut", async () => {
  mount();
  await screen.findByLabelText("Username");
  for (const label of ["Username", "Display name", "Password", "Confirm password"]) {
    expect(screen.getByLabelText(label).hasAttribute("maxlength")).toBe(false);
  }
  fill({ username: "x".repeat(33), name: "x".repeat(65), password: "x".repeat(129) });
  fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
  expect(await screen.findByText("A username has at most 32 characters.")).toBeTruthy();
  expect(screen.getByText("Use at most 64 characters.")).toBeTruthy();
  expect(screen.getByText("Use at most 128 characters.")).toBeTruthy();
  expect(setupRequests()).toEqual([]);
});

test("the username shows the form the server saves while it differs from the typing", async () => {
  mount();
  const username = await screen.findByLabelText("Username");
  fireEvent.change(username, { target: { value: " Spouse.QA " } });
  expect(screen.getByText("Saved as: spouse.qa")).toBeTruthy();
  fireEvent.change(username, { target: { value: "spouse.qa" } });
  expect(screen.queryByText(/Saved as/)).toBeNull();
});

test("the display name hint is one short line", async () => {
  mount();
  await screen.findByLabelText("Display name");
  expect(screen.getByText("Use your name as your bank messages show it.")).toBeTruthy();
});

test("problems found in the browser are named per field and nothing is sent", async () => {
  mount();
  await screen.findByLabelText("Username");
  fill({ username: "x", name: " ", password: "short", confirmation: "other" });
  fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
  expect(await screen.findByText("A username needs at least 3 characters.")).toBeTruthy();
  expect(screen.getByText("Enter a display name.")).toBeTruthy();
  expect(screen.getByText("Use at least 8 characters.")).toBeTruthy();
  expect(screen.getByText("Passwords do not match.")).toBeTruthy();
  expect(setupRequests()).toEqual([]);
});

test("a fresh install shows the registration form without a setup link", async () => {
  mount();
  expect(await screen.findByLabelText("Username")).toBeTruthy();
  expect(screen.getByLabelText("Password")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create admin" })).toBeTruthy();
  expect(screen.queryByText(/docker compose/)).toBeNull();
});

test("a claimed install sends a visitor to login", async () => {
  server.setupRequired = false;
  mount();
  expect(await screen.findByRole("heading", { name: "Log in" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Create admin" })).toBeNull();
  expect(window.location.hash).toBe("");
});
