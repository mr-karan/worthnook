/** @vitest-environment jsdom */
import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { StrictMode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { App } from "./App";
import { Toaster } from "@/components/ui/toast";
import { SessionProvider } from "@/hooks/useSession";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { UndoProvider } from "@/undo/UndoProvider";

const networkFetch = globalThis.fetch;
const banner = "Demo. Fake data resets every night.";
let server: ChildProcess | undefined;
let origin = "";
let cookie = "";
let client: QueryClient;

beforeEach(() => {
  cookie = "";
  localStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 1024px)", media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => true,
  } satisfies MediaQueryList));
  // JSDOM has no cookie jar for Node fetch. Forward real HTTP calls to the
  // fixture server and retain its session cookie, without replacing responses.
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Origin", origin);
    if (cookie) headers.set("Cookie", cookie);
    const response = await networkFetch(new URL(String(input), origin), { ...init, headers });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) cookie = cookies.map((value) => value.split(";")[0]).join("; ");
    return response;
  });
});

afterEach(async () => {
  cleanup();
  client?.clear();
  vi.unstubAllGlobals();
  const child = server;
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
    });
  }
});

async function startServer(demo: boolean) {
  const child = spawn("bun", [resolve("src/test/fixtures/demo-server.mjs")], {
    cwd: resolve(".."), stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env, WORTHNOOK_DEMO_MODE: String(demo),
      WORTHNOOK_DEMO_USERNAME: "visitor", WORTHNOOK_DEMO_PASSWORD: "public-fixture-password",
    },
  });
  server = child;
  origin = await new Promise<string>((resolve, reject) => {
    let output = "";
    let errors = "";
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`Server exited ${code}: ${errors}`)));
    child.stderr?.on("data", (chunk: Buffer) => { errors += chunk.toString(); });
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const ready = output.split("\n").find((line) => line.startsWith("READY "));
      if (ready) resolve(ready.slice(6));
    });
  });
}

function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

function mount(path = "/") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  return render(<StrictMode><QueryClientProvider client={client}>
    <SessionProvider><Toaster><UndoProvider><MemoryRouter initialEntries={[path]}>
      <Location /><App />
    </MemoryRouter></UndoProvider></Toaster></SessionProvider>
  </QueryClientProvider></StrictMode>);
}

test("demo entry redirects to a working pre-filled login and keeps its banner after login", async () => {
  await startServer(true);
  mount();
  expect(await screen.findByDisplayValue("visitor")).toBeTruthy();
  expect(screen.getByDisplayValue("public-fixture-password")).toBeTruthy();
  expect(screen.getByTestId("location").textContent).toBe("/login");
  expect(screen.getByText(banner)).toBeTruthy();
  expect(screen.getByText("Fake data. It resets every night.")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Your data stays on your server." })).toBeNull();
  await expectNoSeriousAxeViolations(document.body);
  fireEvent.click(screen.getByRole("button", { name: "Open the demo" }));
  expect(await screen.findByRole("heading", { name: "Overview" })).toBeTruthy();
  expect(screen.getByTestId("location").textContent).toBe("/overview");
  expect(await screen.findByText(banner)).toBeTruthy();
}, 30_000);

test("demo fields remain editable and a refused login clears the password", async () => {
  await startServer(true);
  mount("/login");
  fireEvent.change(await screen.findByLabelText("Username"), { target: { value: "someone-else" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "incorrect-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Open the demo" }));
  expect(await screen.findByText("Wrong username or password.")).toBeTruthy();
  expect(screen.getByDisplayValue("someone-else")).toBeTruthy();
  const password = screen.getByLabelText("Password");
  expect(password instanceof HTMLInputElement && password.value).toBe("");
  expect(screen.getByText(banner)).toBeTruthy();
}, 30_000);

test.each([true, false])("signed-in entry goes to overview with demo mode %s", async (demo) => {
  await startServer(demo);
  const response = await fetch("/api/v1/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "visitor", password: "public-fixture-password" }),
  });
  expect(response.status).toBe(200);
  mount();
  await screen.findByRole("heading", { name: "Overview" });
  await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/overview"));
  expect(screen.queryByText(banner) !== null).toBe(demo);
}, 30_000);

test("normal entry opens an empty login directly without a banner", async () => {
  await startServer(false);
  mount();
  await screen.findByRole("heading", { name: "Log in" });
  expect(screen.getByTestId("location").textContent).toBe("/login");
  expect(screen.queryByText("Your data stays on your server.")).toBeNull();
  const username = await screen.findByLabelText("Username");
  const password = screen.getByLabelText("Password");
  expect(username instanceof HTMLInputElement && username.value).toBe("");
  expect(password instanceof HTMLInputElement && password.value).toBe("");
  expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
  expect(screen.queryByText("Fake data. It resets every night.")).toBeNull();
  expect(screen.queryByText(banner)).toBeNull();
}, 30_000);
