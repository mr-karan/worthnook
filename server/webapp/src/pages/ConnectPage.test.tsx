/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { loadPage } from "@/api/connections";
import { SessionProvider } from "@/hooks/useSession";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { ConnectPage } from "./ConnectPage";
import { LoginPage } from "./LoginPage";

vi.mock("@/api/connections", async (original) => ({ ...await original<typeof import("@/api/connections")>(), loadPage: vi.fn() }));

const SIGNED = "client_id=c1&scope=read+write+offline_access&sig=signature&exp=9999999999";
const CALLBACK = "http://127.0.0.1:9/callback?code=c&state=s&iss=https%3A%2F%2Fmoney.example";

const server = vi.hoisted(() => {
  const state = {
    signedIn: false,
    resumeNext: "",
    requests: [] as { path: string; body: unknown }[],
  };
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const signed = "client_id=c1&scope=read+write+offline_access&sig=signature&exp=9999999999";
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    if (init?.method === "POST") state.requests.push({ path, body });
    if (path === "/api/v1/users/me") {
      return state.signedIn ? json({ user: { id: "u1", name: "Alex", username: "alex" } }) : json({ error: "Not logged in.", code: "unauthorized" }, 401);
    }
    if (path === "/api/v1/auth/status") return json({ loginEnabled: true, setupRequired: false });
    if (path === "/api/v1/auth/login") return json({ next: `/app/connect?${signed}` });
    if (path === "/api/v1/oauth/continue") return json({ next: state.resumeNext });
    if (path === "/api/v1/oauth/consent/describe") {
      return json({ client: { kind: "self_described", name: "Fixture assistant" }, callbackHost: "127.0.0.1:9", requested: ["read", "write", "offline_access"] });
    }
    if (path === "/api/v1/oauth/consent") return json({ next: "http://127.0.0.1:9/callback?code=c&state=s&iss=https%3A%2F%2Fmoney.example" });
    throw new Error(`Unexpected fetch: ${path}`);
  });
  return state;
});

beforeEach(() => {
  server.signedIn = false;
  server.resumeNext = "";
  server.requests = [];
  vi.mocked(loadPage).mockReset();
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
});

afterEach(cleanup);

function mount(entry: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/connect" element={<ConnectPage />} />
            <Route path="/overview" element={<p>Overview page</p>} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

test("a signed-out person logs in with the signed request and leaves for the server's next address", async () => {
  mount(`/login?${SIGNED}`);
  expect(await screen.findByRole("heading", { name: "Log in to connect" })).toBeTruthy();
  fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "alex" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "invented-fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  await waitFor(() => expect(loadPage).toHaveBeenCalledWith(`/app/connect?${SIGNED}`));
  expect(server.requests).toEqual([{ path: "/api/v1/auth/login", body: { username: "alex", password: "invented-fixture", oauthQuery: SIGNED } }]);
  expect(screen.queryByText("Overview page")).toBeNull();
});

test("a logged-in person resumes without typing, and never lands on Overview", async () => {
  server.signedIn = true;
  server.resumeNext = `/app/connect?${SIGNED}`;
  mount(`/login?${SIGNED}`);
  await waitFor(() => expect(loadPage).toHaveBeenCalledWith(`/app/connect?${SIGNED}`));
  expect(server.requests).toEqual([{ path: "/api/v1/oauth/continue", body: { oauthQuery: SIGNED } }]);
  expect(screen.queryByText("Overview page")).toBeNull();
});

test("a request that demands a fresh login shows the form with the server's new signed request", async () => {
  server.signedIn = true;
  server.resumeNext = "/app/login?client_id=c1&prompt=login&sig=fresh";
  mount(`/login?${SIGNED}`);
  expect(await screen.findByText("The assistant asks you to log in again before it connects.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "alex" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "invented-fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
  await waitFor(() => expect(server.requests.at(-1)).toEqual({ path: "/api/v1/auth/login", body: { username: "alex", password: "invented-fixture", oauthQuery: "client_id=c1&prompt=login&sig=fresh" } }));
});

test("consent shows who asks and sends only the permissions left checked", async () => {
  server.signedIn = true;
  const view = mount(`/connect?${SIGNED}`);
  expect(await screen.findByRole("heading", { name: "Connect Fixture assistant to Worthnook?" })).toBeTruthy();
  expect(screen.getByText("Fixture assistant. The client supplied this name; Worthnook did not check it.")).toBeTruthy();
  expect(screen.getByText("It acts as Alex. After you decide, your browser returns to 127.0.0.1:9.")).toBeTruthy();
  await expectNoSeriousAxeViolations(view.container);
  fireEvent.click(screen.getByRole("checkbox", { name: "Write" }));
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  await waitFor(() => expect(loadPage).toHaveBeenCalledWith(CALLBACK));
  expect(server.requests.at(-1)).toEqual({ path: "/api/v1/oauth/consent", body: { oauthQuery: SIGNED, accept: true, scopes: ["read", "offline_access"] } });
});

test("Connect needs read or write, and Cancel sends a refusal", async () => {
  server.signedIn = true;
  mount(`/connect?${SIGNED}`);
  await screen.findByRole("heading", { name: "Connect Fixture assistant to Worthnook?" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Read" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Write" }));
  expect(screen.getByRole("button", { name: "Connect" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Choose Read, Write or both.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(loadPage).toHaveBeenCalledWith(CALLBACK));
  expect(server.requests.at(-1)).toEqual({ path: "/api/v1/oauth/consent", body: { oauthQuery: SIGNED, accept: false } });
});

test("a signed-out visit to consent goes to login with the same request, and no request is not valid", async () => {
  const view = mount(`/connect?${SIGNED}`);
  expect(await screen.findByRole("heading", { name: "Log in to connect" })).toBeTruthy();
  view.unmount();
  mount("/connect?error=invalid_client");
  expect(await screen.findByRole("heading", { name: "This connection request is not valid" })).toBeTruthy();
  expect(server.requests).toEqual([]);
});
