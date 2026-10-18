/** @vitest-environment jsdom */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { defaultScheduler, notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { UserLogin } from "@/api/adminUsers";
import { qk } from "@/api/keys";

let Toaster: typeof import("@/components/ui/toast")["Toaster"];
let useSession: typeof import("@/hooks/useSession")["useSession"];
let SessionProvider: typeof import("@/hooks/useSession")["SessionProvider"];
let SetupPage: typeof import("../SetupPage")["SetupPage"];
let AppEntry: typeof import("@/components/shell/AppEntry")["AppEntry"];
let HouseholdPanel: typeof import("./HouseholdPanel")["HouseholdPanel"];
let api: typeof import("@/lib/api")["api"];
let authApi: typeof import("@/lib/api")["authApi"];

const networkFetch = globalThis.fetch;
let child: ChildProcess | undefined;
let childExit: Promise<void> = Promise.resolve();
let proxy: Server | undefined;
let bodyFault: { path: string; kind: "cut" | "invalid" } | null = null;
let offlineAfterReset = false;
let failPeopleReads = false;
let writeStatus = 0;
let failedReads = 0;
let client: QueryClient;
let origin = "";
let directory = "";
let cookie = "";
let drop = "";
let competing = false;
let writes = 0;
let setupWrites = 0;
let pending: Promise<Response> = Promise.resolve(new Response());

async function direct(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("origin", origin);
  if (cookie) headers.set("cookie", cookie);
  return bounded(networkFetch(origin + path, { ...init, headers }), "HTTP request");
}

async function bounded<T>(promise: Promise<T>, label: string, milliseconds = 2_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), milliseconds);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function stopFixture(): Promise<void> {
  const process = child;
  if (!process) return;
  try {
    if (origin && process.exitCode === null && process.signalCode === null) {
      await direct("/fixture/release", { method: "POST" });
      await bounded(pending, "Pending mutation");
    }
  } finally {
    try {
      if (process.exitCode === null && process.signalCode === null) {
        process.kill("SIGTERM");
        try {
          await bounded(childExit, "Fixture exit", 1_000);
        } catch {
          process.kill("SIGKILL");
          await bounded(childExit, "Forced fixture exit", 1_000);
        }
      }
    } finally {
      child = undefined;
      if (directory) rmSync(directory, { recursive: true, force: true });
      expect(directory === "" || !existsSync(directory)).toBe(true);
    }
  }
}

beforeAll(async () => {
  notifyManager.setScheduler(queueMicrotask);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input);
    if (init.method === "POST" && path === "/api/v1/auth/setup") setupWrites += 1;
    if (init.method && init.method !== "GET" && path.startsWith("/api/v1/admin/users")) writes += 1;
    if (path === drop && init.method && init.method !== "GET") {
      drop = "";
      if (competing) {
        const response = await direct(path, { ...init, body: JSON.stringify({ username: "contested", name: "Other Admins Person", role: "admin", password: "competitor fixture password" }) });
        expect(response.status).toBe(201);
        pending = direct(path, init);
        await pending;
      } else {
        pending = direct(path, init);
        void pending.catch(() => undefined);
        await waitFor(async () => {
          const response = await direct("/fixture/held");
          expect(await response.json()).toEqual({ held: true });
        });
      }
      throw new TypeError("Connection lost after dispatch");
    }
    if (failPeopleReads && path === "/api/v1/admin/users" && (!init.method || init.method === "GET")) {
      failedReads += 1;
      throw new TypeError("Fixture connection unavailable");
    }
    if (bodyFault?.path === path) {
      const fault = bodyFault;
      bodyFault = null;
      let cut = () => {};
      const server = createServer(async (_request, response) => {
        try {
          const upstream = await direct(path, init);
          writeStatus = upstream.status;
          await bounded(upstream.arrayBuffer(), "Upstream body");
          if (fault.kind === "invalid") {
            response.writeHead(upstream.status, { "content-type": "application/json" });
            response.end("not JSON");
          } else {
            response.writeHead(upstream.status, { "content-type": "application/json", "content-length": "10000" });
            response.write('{"user":');
            cut = () => response.destroy();
          }
        } catch {
          response.destroy();
        }
      });
      proxy = server;
      await bounded(new Promise<void>((ready, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", ready);
      }), "Proxy readiness");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No proxy port");
      const response = await bounded(networkFetch(`http://127.0.0.1:${address.port}/`), "Proxy headers");
      cut();
      return response;
    }
    const response = await direct(path, init);
    if (offlineAfterReset && init.method === "POST" && path.endsWith("/password") && response.ok) {
      writeStatus = response.status;
      failPeopleReads = true;
    }
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = setCookie.split(";")[0] ?? "";
    return response;
  });
  ({ Toaster } = await import("@/components/ui/toast"));
  ({ SessionProvider, useSession } = await import("@/hooks/useSession"));
  ({ SetupPage } = await import("../SetupPage"));
  ({ AppEntry } = await import("@/components/shell/AppEntry"));
  ({ HouseholdPanel } = await import("./HouseholdPanel"));
  ({ api, authApi } = await import("@/lib/api"));
}, 10_000);

beforeEach(async () => {
  cookie = "";
  origin = "";
  directory = mkdtempSync(resolve(tmpdir(), "worthnook-network-test-"));
  localStorage.clear();
  bodyFault = null;
  offlineAfterReset = false;
  failPeopleReads = false;
  failedReads = 0;
  writeStatus = 0;
  writes = 0;
  setupWrites = 0;
  pending = Promise.resolve(new Response());
  const process = spawn("bun", ["--no-env-file", resolve("src/pages/settings/fixtures/lost-response-server.mjs"), directory], {
    cwd: resolve(".."), timeout: 25_000, stdio: ["ignore", "pipe", "pipe"],
  });
  child = process;
  childExit = new Promise<void>((done) => process.once("exit", () => done()));
  try {
    await bounded(new Promise<void>((ready, reject) => {
      process.once("error", reject);
      process.once("exit", () => reject(new Error("Fixture exited before readiness")));
      let output = "";
      process.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const line = output.split("\n").find((item) => item.startsWith("READY "));
        if (!line) return;
        try {
          const value: unknown = JSON.parse(line.slice(6));
          if (!value || typeof value !== "object" || !("origin" in value) || !("directory" in value)
            || typeof value.origin !== "string" || typeof value.directory !== "string") {
            reject(new Error("Invalid fixture readiness"));
            return;
          }
          origin = value.origin;
          directory = value.directory;
          ready();
        } catch (error) {
          reject(error);
        }
      });
    }), "Fixture readiness", 15_000);
  } catch (error) {
    await stopFixture();
    throw error;
  }
}, 10_000);

afterEach(async () => {
  try {
    await act(stopFixture);
  } finally {
    try {
      if (proxy) {
        const server = proxy;
        server.closeAllConnections();
        await bounded(new Promise<void>((done) => server.close(() => done())), "Proxy exit");
        proxy = undefined;
      }
    } finally {
      cleanup();
      client?.clear();
      window.history.replaceState(null, "", "/");
      drop = "";
      competing = false;
    }
  }
});
afterAll(() => {
  vi.unstubAllGlobals();
  notifyManager.setScheduler(defaultScheduler);
});

function mount(element: React.ReactNode) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <SessionProvider><MemoryRouter initialEntries={["/setup"]}><Toaster><Routes>
      <Route path="/setup" element={element} />
      <Route path="/login" element={<p>Normal login</p>} />
    </Routes></Toaster></MemoryRouter></SessionProvider>
  </QueryClientProvider>);
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function fill(username: string, name: string, password = "requested fixture password") {
  change("Username", username);
  change("Display name", name);
  change("Password", password);
  change("Confirm password", password);
}
async function hold(path: string) {
  expect((await direct("/fixture/hold", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path }) })).status).toBe(200);
  drop = path;
}
async function release(status: number) {
  await act(async () => {
    await direct("/fixture/release", { method: "POST" });
    expect((await bounded(pending, "Pending mutation")).status).toBe(status);
  });
}
async function createAdmin() {
  const response = await direct("/api/v1/auth/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "networkadmin", name: "Network Admin", password: "admin fixture password" }) });
  expect(response.status).toBe(201);
  await signIn();
}
async function signIn() {
  const response = await fetch("/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "networkadmin", password: "admin fixture password" }) });
  expect(response.status).toBe(200);
}

function openApp() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <SessionProvider><MemoryRouter initialEntries={["/"]}><Toaster><Routes>
      <Route path="/" element={<AppEntry />} />
      <Route path="/setup" element={<SetupPage />} />
      <Route path="/login" element={<h1>Log in</h1>} />
      <Route path="/overview" element={<h1>Overview</h1>} />
    </Routes></Toaster></MemoryRouter></SessionProvider>
  </QueryClientProvider>);
}

test("the app entry takes an empty install straight to setup", async () => {
  openApp();
  expect(await screen.findByRole("heading", { name: "Set up Worthnook" })).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Public navigation" })).toBeNull();
});

test("the app entry takes a signed-out household straight to login", async () => {
  await createAdmin();
  await authApi.logout();
  openApp();
  expect(await screen.findByRole("heading", { name: "Log in" })).toBeTruthy();
  expect(screen.queryByText("Your data stays on your server.")).toBeNull();
});

test("the app entry opens the dashboard for a signed-in household", async () => {
  await createAdmin();
  openApp();
  expect(await screen.findByRole("heading", { name: "Overview", level: 1 })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Log in" })).toBeNull();
});

test("setup stays uncertain until a late commit is observed and never replays the claim", async () => {
  window.history.replaceState(null, "", "/app/setup");
  mount(<SetupPage />);
  await screen.findByLabelText("Username");
  fill("networkadmin", "Network Admin", "admin fixture password");
  await hold("/api/v1/auth/setup");
  fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
  const uncertain = await screen.findByText(/Setup may still finish/);
  expect(uncertain.textContent).toContain("The server did not answer");
  expect(screen.queryByRole("button", { name: "Create admin" })).toBeNull();
  expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
  expect(await screen.findByText(/Setup may still finish/)).toBeTruthy();
  await release(201);
  fireEvent.click(screen.getByRole("button", { name: "Refresh status" }));
  expect(await screen.findByText("This Worthnook already has an admin.")).toBeTruthy();
  expect((await direct("/api/v1/auth/status")).status).toBe(200);
  await signIn();
  expect(setupWrites).toBe(1);
});

test("a late add shows uncertainty, then the actual row without claiming its password", async () => {
  await createAdmin();
  mount(<HouseholdPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Add person" }));
  await screen.findByLabelText("Username");
  fill("latemember", "Late Member");
  await hold("/api/v1/admin/users");
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add person" }));
  expect(await screen.findByText(/Adding latemember may still finish/)).toBeTruthy();
  await release(201);
  fireEvent.click(screen.getByRole("button", { name: "Refresh list" }));
  const row = await screen.findByRole("status", { name: "Observed person" });
  expect(row.textContent).toContain("Late Member");
  expect(row.textContent).toContain("Member");
  expect(row.textContent).toContain("cannot tell whether this request created it or which password works");
  expect(writes).toBe(1);
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Add person" }).hasAttribute("disabled")).toBe(true);
});

test("a competing admin's row stays inspectable and requires an explicit password reset", async () => {
  await createAdmin();
  mount(<HouseholdPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Add person" }));
  await screen.findByLabelText("Username");
  fill("contested", "Requested Person");
  competing = true;
  drop = "/api/v1/admin/users";
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add person" }));
  const row = await screen.findByRole("status", { name: "Observed person" });
  expect(row.textContent).toContain("Other Admins Person");
  expect(row.textContent).toContain("Admin");
  expect(row.textContent).toContain("cannot tell whether this request created it or which password works");
  expect((await bounded(pending, "Pending mutation")).status).toBe(409);
  const login = await direct("/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "contested", password: "requested fixture password" }) });
  expect(login.status).toBe(401);
  expect(writes).toBe(1);
  fireEvent.click(screen.getByRole("button", { name: "Reset password for Other Admins Person" }));
  expect(await screen.findByRole("dialog", { name: "Reset password for Other Admins Person" })).toBeTruthy();
  expect(screen.getByLabelText("Password").getAttribute("value")).toBe("");
  expect(writes).toBe(1);
});

test("a late rename stays uncertain until the requested values appear in a fresh list", async () => {
  await createAdmin();
  expect((await direct("/api/v1/admin/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "latemember", name: "Late Member", password: "member fixture password" }) })).status).toBe(201);
  mount(<HouseholdPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Rename Late Member" }));
  await screen.findByLabelText("Display name");
  change("Display name", "Renamed Late Member");
  const response = await direct("/api/v1/admin/users");
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object" || !("users" in payload) || !Array.isArray(payload.users)) throw new Error("Invalid fixture list");
  const person: unknown = payload.users.find((value: unknown) => value && typeof value === "object" && "username" in value && value.username === "latemember");
  if (!person || typeof person !== "object" || !("id" in person) || typeof person.id !== "string") throw new Error("Missing fixture member");
  await hold(`/api/v1/admin/users/${person.id}`);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Renaming may still finish/)).toBeTruthy();
  await release(200);
  fireEvent.click(screen.getByRole("button", { name: "Refresh list" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename Late Member" })).toBeNull());
  expect(await screen.findByRole("button", { name: "Rename Renamed Late Member" })).toBeTruthy();
  expect(writes).toBe(1);
});

function SessionIndicator() {
  const { session } = useSession();
  return <p role="status" aria-label="Session state">{session.kind}</p>;
}

test.each(["cut", "invalid"] satisfies Array<"cut" | "invalid">)("setup keeps a committed %s body reply uncertain without replaying its claim", async (kind) => {
  window.history.replaceState(null, "", "/app/setup");
  mount(<SetupPage />);
  await screen.findByLabelText("Username");
  fill("networkadmin", "Network Admin", "admin fixture password");
  bodyFault = { path: "/api/v1/auth/setup", kind };
  fireEvent.click(screen.getByRole("button", { name: "Create admin" }));
  await screen.findByText("This Worthnook already has an admin.");
  expect(writeStatus).toBe(201);
  expect(screen.queryByRole("button", { name: "Create admin" })).toBeNull();
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(window.location.hash).toBe("");
  expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
  expect(await (await direct("/api/v1/auth/status")).json()).toMatchObject({ setupRequired: false, loginEnabled: true });
  await signIn();
  expect(setupWrites).toBe(1);
});

test.each(["cut", "invalid"] satisfies Array<"cut" | "invalid">)("add observes the real person after a committed %s body without claiming a password", async (kind) => {
  await createAdmin();
  mount(<HouseholdPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Add person" }));
  await screen.findByLabelText("Username");
  fill("bodymember", "Body Member");
  bodyFault = { path: "/api/v1/admin/users", kind };
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add person" }));
  const row = await screen.findByRole("status", { name: "Observed person" });
  expect(writeStatus).toBe(201);
  expect(row.textContent).toContain("Body Member");
  expect(row.textContent).toContain("cannot tell whether this request created it or which password works");
  expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Add person" }).hasAttribute("disabled")).toBe(true);
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect((await direct("/api/v1/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "bodymember", password: "requested fixture password" }) })).status).toBe(200);
  expect(writes).toBe(1);
});

test("rename observes the committed values after a cut body without resubmitting", async () => {
  await createAdmin();
  mount(<HouseholdPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "Rename Network Admin" }));
  change("Display name", "Body Rename");
  const user = await authApi.session();
  if (!user) throw new Error("Missing fixture admin");
  bodyFault = { path: `/api/v1/admin/users/${user.id}`, kind: "cut" };
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rename Network Admin" })).toBeNull());
  expect(await screen.findByRole("button", { name: "Rename Body Rename" })).toBeTruthy();
  expect(writeStatus).toBe(200);
  expect((await authApi.session())?.name).toBe("Body Rename");
  expect(writes).toBe(1);
});

test("acknowledged self-reset ends the local actor and private caches before a failed read", async () => {
  await createAdmin();
  mount(<><SessionIndicator /><HouseholdPanel /></>);
  await waitFor(() => expect(screen.getByRole("status", { name: "Session state" }).textContent).toBe("signedIn"));
  client.setQueryData(["fixture-private"], { value: "private fixture response" });
  client.setQueryData(["auth", "session"], { value: "private fixture actor" });
  client.setQueryData(["auth", "status"], { loginEnabled: true, setupRequired: false });
  client.getMutationCache().build(client, { mutationKey: ["fixture-private"] }, { status: "success", data: "private fixture mutation", context: undefined, error: null, failureCount: 0, failureReason: null, isPaused: false, variables: undefined, submittedAt: 0 });
  localStorage.setItem("worthnook_snapshot_key", "fixture snapshot material");
  offlineAfterReset = true;
  fireEvent.click(await screen.findByRole("button", { name: "Reset password for Network Admin" }));
  change("Password", "replacement fixture password");
  change("Confirm password", "replacement fixture password");
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Reset your password" })).toBeNull());
  expect(writeStatus).toBe(200);
  expect((await direct("/api/v1/users/me")).status).toBe(401);
  expect(screen.getByRole("status", { name: "Session state" }).textContent).toBe("signedOut");
  expect(localStorage.getItem("worthnook_session_user")).toBeNull();
  expect(localStorage.getItem("worthnook_snapshot_key")).toBeNull();
  expect(client.getQueryData(["fixture-private"])).toBeUndefined();
  expect(client.getQueryData(["auth", "session"])).toBeUndefined();
  expect(client.getQueryData(["auth", "status"])).toEqual({ loginEnabled: true, setupRequired: false });
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  await expect(api.get("/api/v1/admin/users")).rejects.toMatchObject({ status: 0 });
  expect(failedReads).toBeGreaterThan(0);
  expect(screen.getByRole("status", { name: "Session state" }).textContent).toBe("signedOut");
  expect(screen.queryByLabelText("Password")).toBeNull();
  expect(writes).toBe(1);
});

test("an ambiguous self-reset body does not claim the local session ended", async () => {
  await createAdmin();
  mount(<><SessionIndicator /><HouseholdPanel /></>);
  await waitFor(() => expect(screen.getByRole("status", { name: "Session state" }).textContent).toBe("signedIn"));
  const user = await authApi.session();
  if (!user) throw new Error("Missing fixture admin");
  bodyFault = { path: `/api/v1/admin/users/${user.id}/password`, kind: "cut" };
  fireEvent.click(await screen.findByRole("button", { name: "Reset password for Network Admin" }));
  change("Password", "replacement fixture password");
  change("Confirm password", "replacement fixture password");
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  expect((await screen.findByRole("alert")).textContent).toContain("may or may not have changed");
  expect(writeStatus).toBe(200);
  expect((await direct("/api/v1/users/me")).status).toBe(401);
  expect(localStorage.getItem("worthnook_session_user")).not.toBeNull();
  expect(screen.getByLabelText("Password").getAttribute("value")).toBe("");
  expect(screen.queryByText("Password reset. Log in with the new password.")).toBeNull();
  expect(writes).toBe(1);
});

test("resetting another person preserves the signed-in admin", async () => {
  await createAdmin();
  expect((await direct("/api/v1/admin/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "othermember", name: "Other Member", password: "member fixture password" }) })).status).toBe(201);
  mount(<><SessionIndicator /><HouseholdPanel /></>);
  await waitFor(() => expect(screen.getByRole("status", { name: "Session state" }).textContent).toBe("signedIn"));
  offlineAfterReset = true;
  fireEvent.click(await screen.findByRole("button", { name: "Reset password for Other Member" }));
  change("Password", "replacement fixture password");
  change("Confirm password", "replacement fixture password");
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Reset password for Other Member" })).toBeNull());
  expect(await screen.findByText("Password reset for Other Member. Their browsers are logged out.")).toBeTruthy();
  expect(failedReads).toBeGreaterThan(0);
  expect(writeStatus).toBe(200);
  expect((await direct("/api/v1/users/me")).status).toBe(200);
  expect(screen.getByRole("status", { name: "Session state" }).textContent).toBe("signedIn");
  expect(localStorage.getItem("worthnook_session_user")).not.toBeNull();
  expect(writes).toBe(1);
});

test("resetting a passwordless person refreshes their login badge", async () => {
  await createAdmin();
  expect((await direct("/fixture/passwordless-person", { method: "POST" })).status).toBe(200);
  const login = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "passwordlessfixture", password: "replacement fixture password" }) };
  expect((await direct("/api/v1/auth/login", login)).status).toBe(401);
  mount(<><SessionIndicator /><HouseholdPanel /></>);
  await waitFor(() => expect(screen.getByRole("status", { name: "Session state" }).textContent).toBe("signedIn"));
  expect(await screen.findByText("Cannot log in")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reset password for Passwordless Fixture" }));
  change("Password", "replacement fixture password");
  change("Confirm password", "replacement fixture password");
  fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
  expect(await screen.findByText("Password reset for Passwordless Fixture. Their browsers are logged out.")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Reset password for Passwordless Fixture" })).toBeNull());
  expect((await direct("/api/v1/auth/login", login)).status).toBe(200);
  const response = await direct("/api/v1/admin/users");
  expect(response.status).toBe(200);
  const payload: unknown = await response.json();
  expect(payload).toMatchObject({ users: expect.arrayContaining([expect.objectContaining({ username: "passwordlessfixture", canLogIn: true })]) });
  expect((await direct("/api/v1/users/me")).status).toBe(200);
  expect(screen.getByRole("status", { name: "Session state" }).textContent).toBe("signedIn");
  expect(writes).toBe(1);
  await waitFor(() => expect(screen.queryByText("Cannot log in")).toBeNull());
  expect(client.getQueryData<UserLogin[]>(qk.adminUsers)?.find((person) => person.username === "passwordlessfixture")?.canLogIn).toBe(true);
});

test("an actual HTTP field refusal stays distinct from an unknown write", async () => {
  await createAdmin();
  await expect(api.post("/api/v1/admin/users", { username: "bad", name: "", password: "member fixture password" })).rejects.toMatchObject({ status: 400 });
  await expect(authApi.setup({ username: "networkadmin", name: "Network Admin", password: "admin fixture password" })).rejects.toMatchObject({ status: 409 });
  expect((await direct("/api/v1/users/me")).status).toBe(200);
});

test("a blocked release still terminates the child and removes its database", async () => {
  await createAdmin();
  await hold("/api/v1/admin/users");
  pending = direct("/api/v1/admin/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "heldmember", name: "Held Member", password: "member fixture password" }) });
  void pending.catch(() => undefined);
  await waitFor(async () => expect(await (await direct("/fixture/held")).json()).toEqual({ held: true }));
  expect((await direct("/fixture/block-release", { method: "POST" })).status).toBe(200);
  const process = child;
  await expect(stopFixture()).rejects.toThrow("HTTP request timed out");
  expect(process?.exitCode).toBe(0);
  expect(existsSync(directory)).toBe(false);
});
