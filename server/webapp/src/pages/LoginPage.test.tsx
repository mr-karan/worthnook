/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { SessionProvider } from "@/hooks/useSession";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { LoginPage, SessionPending } from "./LoginPage";

const server = vi.hoisted(() => ({
  loginEnabled: true,
  setupRequired: false,
  logins: [] as unknown[],
  loginAnswer: { status: 401, body: { error: "Wrong username or password.", code: "invalid_credentials" } as unknown },
}));

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  server.loginEnabled = true;
  server.setupRequired = false;
  server.logins = [];
  server.loginAnswer = { status: 401, body: { error: "Wrong username or password.", code: "invalid_credentials" } };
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
    if (path === "/api/v1/users/me") return json({ error: "Not logged in.", code: "unauthorized" }, 401);
    if (path === "/api/v1/auth/status") return json({ loginEnabled: server.loginEnabled, setupRequired: server.setupRequired });
    if (path === "/api/v1/auth/login") {
      server.logins.push(JSON.parse(String(init?.body)));
      return json(server.loginAnswer.body, server.loginAnswer.status);
    }
    throw new Error(`Unexpected fetch: ${path}`);
  }));
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(expired = false, state: Record<string, unknown> = { from: "/budget?month=2026-06", expired }) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[{ pathname: "/login", state }]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/setup" element={<p>Setup page</p>} />
            <Route path="/budget" element={<p>Plan page</p>} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

test("an expired session explains the redirect, but a plain visit does not", async () => {
  const view = mount(true);
  expect(await screen.findByRole("status")).toBeTruthy();
  expect(screen.getByText("Your session ended. Log in again.")).toBeTruthy();
  view.unmount();
  mount();
  await screen.findByLabelText("Username");
  expect(screen.queryByRole("status")).toBeNull();
});

test("an install with no user sends the operator to setup, not to a host command", async () => {
  server.loginEnabled = false;
  server.setupRequired = true;
  mount();
  fireEvent.click(await screen.findByRole("link", { name: "Set it up" }));
  expect(await screen.findByText("Setup page")).toBeTruthy();
  expect(screen.queryByText(/user:add/)).toBeNull();
});

test("an inaccessible install explains recovery without putting host commands in the login screen", async () => {
  server.loginEnabled = false;
  mount();
  await screen.findByText(/Login is unavailable/);
  expect(screen.getByRole("link", { name: "Account recovery" }).getAttribute("href")).toBe("https://worthnook.app/docs/household/#reset-a-password");
  expect(screen.queryByText(/user:passwd/)).toBeNull();
  expect(screen.queryByLabelText("Password")).toBeNull();
});

test("a username handed over by setup is filled in", async () => {
  mount(false, { username: "owner" });
  expect(((await screen.findByLabelText("Username")) as HTMLInputElement).value).toBe("owner");
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
});

test("a refused login shows the server's answer and clears the password", async () => {
  mount();
  fireEvent.change(await screen.findByLabelText("Username"), { target: { value: " Alex " } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "not the password" } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  expect(await screen.findByText("Wrong username or password.")).toBeTruthy();
  expect(server.logins).toEqual([{ username: "Alex", password: "not the password" }]);
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  await expectNoSeriousAxeViolations(document.body);
});

test("a successful login returns the person to the page that sent them", async () => {
  server.loginAnswer = { status: 200, body: { user: { id: "p1", name: "Alex", username: "alex" } } };
  mount();
  fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "alex" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a fixture password" } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  await waitFor(() => expect(screen.getByText("Plan page")).toBeTruthy());
});

test("an empty form asks for both fields and sends nothing", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Log in" }));
  expect(await screen.findByText("Enter your username and password.")).toBeTruthy();
  expect(server.logins).toEqual([]);
});

// Setup refuses a password over 128 characters, so login names that limit instead of the server's validator text.
test("an over-long password states the limit and sends nothing", async () => {
  mount();
  fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "priya" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "x".repeat(129) } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  expect((await screen.findByText("A password has at most 128 characters.")).id).toBe("login-error");
  expect(server.logins).toEqual([]);
});

test("the session check says in words that the app is loading", () => {
  render(<SessionPending />);
  expect(screen.getByRole("status").textContent).toBe("Loading Worthnook…");
});
