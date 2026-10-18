/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { UNAUTHORIZED_EVENT } from "@/lib/api";
import { SessionProvider, useSession } from "./useSession";

let store: Map<string, string>;
let controls: ReturnType<typeof useSession> | null = null;

beforeEach(() => {
  store = new Map();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  controls = null;
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ALEX = { id: "u1", name: "Alex", username: "alex" };

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function Probe() {
  const session = useSession();
  controls = session;
  const state = session.session;
  const who = state.kind === "signedIn" ? state.user.id : "nobody";
  return <p>{state.kind} {state.kind === "signedIn" ? state.user.name : ""} user:{who}</p>;
}

function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionProvider><Probe /></SessionProvider>
    </QueryClientProvider>,
  );
}

test("a live session names the user", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({ user: ALEX })));
  mount();
  await screen.findByText("signedIn Alex user:u1");
});

test("no session means logged out, and a 401 later ends the session and its snapshot key", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({ error: "Not logged in.", code: "unauthorized" }, 401)));
  mount();
  await screen.findByText("signedOut user:nobody");

  vi.stubGlobal("fetch", vi.fn(async () => json({ user: ALEX })));
  store.set("worthnook_snapshot_key", "snapshot-key");
  cleanup();
  mount();
  await screen.findByText("signedIn Alex user:u1");
  act(() => { window.dispatchEvent(new Event(UNAUTHORIZED_EVENT)); });
  await screen.findByText("signedOut user:nobody");
  expect(store.has("worthnook_snapshot_key")).toBe(false);
  expect(store.has("worthnook_session_user")).toBe(false);
});

test("offline, the last person stays logged in so cached reads still show", async () => {
  store.set("worthnook_session_user", JSON.stringify(ALEX));
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network down"); }));
  mount();
  await screen.findByText("signedIn Alex user:u1");
  cleanup();
  store.clear();
  mount();
  await screen.findByText("signedOut user:nobody");
});

test("logging in replaces the last person's snapshots; a refused login leaves the browser logged out", async () => {
  store.set("worthnook_snapshot_key", "previous-person");
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === "/api/v1/users/me") return json({ error: "Not logged in.", code: "unauthorized" }, 401);
    return json({ user: { id: "u2", name: "Sam", username: "sam" } });
  });
  vi.stubGlobal("fetch", fetcher);
  mount();
  await screen.findByText("signedOut user:nobody");
  store.set("worthnook_snapshot_key", "previous-person");
  await act(async () => { await controls?.logIn("sam", "a fixture password"); });
  await screen.findByText("signedIn Sam user:u2");
  expect(store.has("worthnook_snapshot_key")).toBe(false);

  fetcher.mockImplementation(async () => json({ error: "Wrong username or password.", code: "invalid_credentials" }, 401));
  cleanup();
  store.clear();
  mount();
  await screen.findByText("signedOut user:nobody");
  await expect(controls?.logIn("alex", "wrong")).rejects.toThrow("Wrong username or password.");
  await waitFor(() => expect(screen.getByText("signedOut user:nobody")).toBeTruthy());
});
