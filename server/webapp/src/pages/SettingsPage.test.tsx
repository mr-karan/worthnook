/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { UserLogin } from "@/api/adminUsers";
import type { ApiKey } from "@/api/apiKeys";
import type { Connection } from "@/api/connections";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { SettingsPage } from "./SettingsPage";

const KEY: ApiKey = {
  id: "k1", name: "iPhone", scopes: ["read", "write"],
  createdAt: Date.UTC(2026, 8, 1), lastUsedAt: null, expiresAt: Date.UTC(2026, 11, 1), revoked: false,
};

const CONNECTION: Connection = {
  clientId: "https://assistant.example/oauth/client.json",
  client: { kind: "metadata_document", name: "Example assistant", host: "assistant.example" },
  scopes: ["read", "write"], mayRefresh: true, connectedAt: Date.UTC(2026, 9, 1),
};

// The API client reads `fetch` at module load, so the stub must exist before imports.
const server = vi.hoisted(() => {
  const state = {
    keys: [] as ApiKey[],
    connections: [] as Connection[],
    requests: [] as { method: string; path: string; body: unknown }[],
    loggedOutEverywhere: 0,
    logoutFailure: false,
    salaryDay: 26,
    people: [] as UserLogin[],
    peopleAnswer: "admin" as "admin" | "member" | "unreachable" | "session_ended",
    loseNextAnswer: false,
  };
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    state.requests.push({ method, path, body });
    if (path === "/api/v1/settings/salary-day") {
      if (method === "PUT") state.salaryDay = (body as { salaryDay: number }).salaryDay;
      return json({ salaryDay: state.salaryDay });
    }
    if (path.startsWith("/api/v1/month?")) {
      const startDay = Number(new URL(path, "https://fixture.invalid").searchParams.get("startDay"));
      return json({ startDay, today: "2026-09-15", startDate: "2026-08-26", endDate: "2026-09-25", next: { startDate: "2026-09-26", endDate: "2026-10-25" } });
    }
    if (path.startsWith("/api/v1/admin/users")) {
      if (state.peopleAnswer === "unreachable") throw new TypeError("Failed to fetch");
      if (state.peopleAnswer === "session_ended" && method === "GET") return json({ error: "Unauthorized.", code: "unauthorized" }, 401);
      if (state.peopleAnswer === "member") return json({ error: "Only an admin can manage household logins.", code: "admin_required" }, 403);
      let answer: Response;
      if (method === "GET") answer = json({ users: state.people });
      else if (method === "POST" && path === "/api/v1/admin/users") {
        const fields = body as { username: string; name: string; role: UserLogin["role"] };
        const created: UserLogin = { id: `u${state.people.length + 1}`, username: fields.username, name: fields.name, role: fields.role, canLogIn: true };
        state.people = [...state.people, created];
        answer = json({ user: created }, 201);
      } else if (method === "PATCH") {
        const id = path.split("/").at(-1);
        state.people = state.people.map((person) => person.id === id ? { ...person, ...(body as Partial<UserLogin>) } : person);
        answer = json({ user: state.people.find((person) => person.id === id) });
      } else answer = json({ ok: true });
      if (method !== "GET" && state.loseNextAnswer) {
        state.loseNextAnswer = false;
        throw new TypeError("Failed to fetch");
      }
      return answer;
    }
    if (method === "GET" && path === "/api/v1/keys") return json({ keys: state.keys });
    if (method === "GET" && path === "/api/v1/oauth/connections") return json({ connections: state.connections });
    const disconnect = /^\/api\/v1\/oauth\/connections\/([^/]+)$/.exec(path);
    if (method === "DELETE" && disconnect) {
      state.connections = state.connections.filter((connection) => connection.clientId !== decodeURIComponent(disconnect[1] ?? ""));
      return json({ ok: true });
    }
    if (method === "PUT" && path === "/api/v1/users/me/password") return json({ ok: true });
    if (method === "POST" && path === "/api/v1/keys") {
      const created: ApiKey = { id: "k-new", name: "MCP agent", scopes: ["read", "write"], createdAt: Date.UTC(2026, 8, 28), lastUsedAt: null, expiresAt: null, revoked: false };
      state.keys = [...state.keys, created];
      return json({ key: created, secret: "wn_fixture-secret-shown-once" }, 201);
    }
    const revoke = /^\/api\/v1\/keys\/([^/]+)$/.exec(path);
    if (method === "DELETE" && revoke) {
      state.keys = state.keys.map((key) => (key.id === revoke[1] ? { ...key, revoked: true } : key));
      return json({ key: state.keys.find((key) => key.id === revoke[1]) });
    }
    return json({ error: `Unexpected ${method} ${path}` }, 500);
  });
  return state;
});

vi.mock("@/hooks/useSession", () => ({
  useSession: () => ({
    session: { kind: "signedIn", user: { id: "u1", name: "Alex", username: "alex" } },
    logOutEverywhere: async () => {
      if (server.logoutFailure) throw new Error("Could not end browser sessions.");
      server.loggedOutEverywhere += 1;
    },
  }),
}));

let wideScreen = true;
beforeEach(() => {
  wideScreen = true;
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    matches: wideScreen, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
    dispatchEvent: () => true,
  }));
  server.keys = [KEY];
  server.connections = [];
  server.requests = [];
  server.loggedOutEverywhere = 0;
  server.logoutFailure = false;
  server.salaryDay = 26;
  server.people = [
    { id: "u1", name: "Alex", username: "alex", role: "admin", canLogIn: true },
    { id: "p2", name: "Person 2", username: "person2", role: "admin", canLogIn: false },
  ];
  server.peopleAnswer = "admin";
  server.loseNextAnswer = false;
});
afterEach(cleanup);

function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter><SettingsPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

function writes() {
  return server.requests.filter((request) => request.method !== "GET");
}

test("API keys list their scopes, use and expiry, and pass axe", async () => {
  mount();
  const row = (await screen.findByText("iPhone")).closest("tr");
  if (!row) throw new Error("no API key row");
  expect(within(row).getByText("read")).toBeTruthy();
  expect(within(row).getByText("write")).toBeTruthy();
  expect(within(row).getByText("Never")).toBeTruthy();
  expect(within(row).getByText("1 Dec 2026")).toBeTruthy();
  expect(screen.queryByText(/profile/i)).toBeNull();
  expect(screen.queryByText(/token/i)).toBeNull();
  await expectNoSeriousAxeViolations(document.body);
});

test("a revoked key stays listed without a revoke action", async () => {
  server.keys = [{ ...KEY, revoked: true }];
  mount();
  const row = (await screen.findByText("iPhone")).closest("tr");
  if (!row) throw new Error("no API key row");
  expect(within(row).getByText("Revoked")).toBeTruthy();
  expect(within(row).queryByRole("button")).toBeNull();
});

test("no API keys says so", async () => {
  server.keys = [];
  mount();
  expect(await screen.findByText("No API keys yet.")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "Create key" })).toHaveLength(1);
  expect(screen.getByText("Use Create key above to add one.")).toBeTruthy();
});

test("a new API key's secret shows once, after the scopes chosen", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Create key" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).queryByText(/owner|profile/i)).toBeNull();
  fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
  expect(await within(dialog).findByText("Enter a name.")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "MCP agent" } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "write" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
  await waitFor(() => expect(writes()).toEqual([{
    method: "POST",
    path: "/api/v1/keys",
    body: { name: "MCP agent", scopes: ["read", "write"] },
  }]));
  expect((await within(dialog).findByLabelText("API key") as HTMLInputElement).value).toBe("wn_fixture-secret-shown-once");
  expect(within(dialog).getByText("This API key does not show again. Copy it now.")).toBeTruthy();
  await expectNoSeriousAxeViolations(document.body);
  fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByText("wn_fixture-secret-shown-once")).toBeNull());
  expect(await screen.findByText("MCP agent")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Create key" }));
  expect((await screen.findByRole("dialog")).textContent).not.toContain("wn_fixture-secret-shown-once");
});

test("the scopes are read and write, and write includes read", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Create key" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getAllByRole("checkbox")).toHaveLength(2);
  const read = within(dialog).getByRole("checkbox", { name: "read" });
  const write = within(dialog).getByRole("checkbox", { name: "write" });
  fireEvent.click(read);
  expect(read.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(write);
  expect([read.getAttribute("aria-checked"), write.getAttribute("aria-checked")]).toEqual(["true", "true"]);
  fireEvent.click(read);
  expect([read.getAttribute("aria-checked"), write.getAttribute("aria-checked")]).toEqual(["false", "false"]);
});

test("an expiry must be 1 to 365 whole days, and a valid one is sent", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Create key" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Shortcut" } });
  const expiry = within(dialog).getByLabelText("Expires after (days)");
  for (const value of ["1.5", "0", "366"]) {
    fireEvent.change(expiry, { target: { value } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    expect(await within(dialog).findByText("Enter 1 to 365 days, or leave it empty.")).toBeTruthy();
  }
  expect(writes()).toEqual([]);
  fireEvent.change(expiry, { target: { value: "90" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
  await waitFor(() => expect(writes()).toEqual([{
    method: "POST",
    path: "/api/v1/keys",
    body: { name: "Shortcut", scopes: ["read"], expiresInDays: 90 },
  }]));
});

test("revoking asks first, then shows the key as revoked", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Revoke iPhone" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(within(confirm).getByText("Revoke iPhone?")).toBeTruthy();
  expect(writes()).toEqual([]);
  fireEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
  await waitFor(() => expect(writes()).toEqual([{ method: "DELETE", path: "/api/v1/keys/k1", body: undefined }]));
  expect(await screen.findByText("Revoked")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Revoke iPhone" })).toBeNull();
});

test("password changes accept the eleven-character dev password and show the eight-character minimum", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Change password" }));
  const newPassword = screen.getByLabelText("New password");
  expect(newPassword.getAttribute("minlength")).toBe("8");
  expect(screen.getByText("Use 8 to 128 characters. Other browser sessions will end.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "old fixture password" } });
  fireEvent.change(newPassword, { target: { value: "devpassword" } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "devpassword" } });
  fireEvent.click(screen.getByRole("button", { name: "Save password" }));
  expect(await screen.findByText("Password changed. Other browser sessions have ended.")).toBeTruthy();
  expect(writes()).toEqual([{
    method: "PUT", path: "/api/v1/users/me/password",
    body: { currentPassword: "old fixture password", newPassword: "devpassword" },
  }]);
});

test("password confirmation must match before sending a change", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Change password" }));
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "old fixture password" } });
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: "new fixture password" } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "different fixture password" } });
  fireEvent.click(screen.getByRole("button", { name: "Save password" }));
  expect(await screen.findByText("Passwords do not match.")).toBeTruthy();
  expect(writes()).toEqual([]);
});

test("log out everywhere asks first", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Log out everywhere" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(server.loggedOutEverywhere).toBe(0);
  fireEvent.click(within(confirm).getByRole("button", { name: "Log out everywhere" }));
  await waitFor(() => expect(server.loggedOutEverywhere).toBe(1));
});

test("the month start day shows the saved value and saves a valid day", async () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  const input = await screen.findByLabelText("Month starts on") as HTMLInputElement;
  await waitFor(() => expect(input.value).toBe("26"));
  expect(screen.getByText("Choose a day from 1 to 28.")).toBeTruthy();
  fireEvent.change(input, { target: { value: "5" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save month start day" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Save month start day" }));
  await waitFor(() => expect(writes()).toEqual([{ method: "PUT", path: "/api/v1/settings/salary-day", body: { salaryDay: 5 } }]));
  await waitFor(() => expect(server.requests.filter((r) => r.method === "GET" && r.path === "/api/v1/settings/salary-day")).toHaveLength(2));
  expect(input.value).toBe("5");
});

test("saving the month start day marks the cached Overview and pace figures stale", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const overviewKey = ["summary", "overview", "today"];
  const paceKey = ["summary", "reports", "pace", "today"];
  client.setQueryData(overviewKey, { period: { salaryDay: 26 } });
  client.setQueryData(paceKey, { days: [] });
  const dependentKeys = [["summary", "month", "current"], ["summary", "reports", "history"], ["budget", "plan", "2026-08"], ["transaction-search", "configured"], ["accounts", "activity"]];
  for (const key of dependentKeys) client.setQueryData(key, {});
  mount(client);
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  const input = await screen.findByLabelText("Month starts on") as HTMLInputElement;
  await waitFor(() => expect(input.value).toBe("26"));
  expect(client.getQueryState(overviewKey)?.isInvalidated).toBe(false);
  fireEvent.change(input, { target: { value: "5" } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Save month start day" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Save month start day" }));
  await waitFor(() => expect(client.getQueryState(overviewKey)?.isInvalidated).toBe(true));
  expect(client.getQueryState(paceKey)?.isInvalidated).toBe(true);
  for (const key of dependentKeys) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
});

test("a month start day outside 1 to 28 is refused before any request", async () => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  const input = await screen.findByLabelText("Month starts on") as HTMLInputElement;
  await waitFor(() => expect(input.value).toBe("26"));
  for (const bad of ["0", "29", "1.5", ""]) {
    fireEvent.change(input, { target: { value: bad } });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save month start day" }).hasAttribute("disabled")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Save month start day" }));
    expect(await screen.findByText("Enter a whole number from 1 to 28.")).toBeTruthy();
  }
  expect(writes()).toEqual([]);
});

test("Settings groups household, login and keys, with a plain-text username", async () => {
  mount();
  await screen.findByRole("heading", { name: "People" });
  expect(screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent)).toEqual(["Your account", "People", "Connected assistants", "API keys"]);
  const username = screen.getByLabelText("Username");
  expect(username.tagName).toBe("P");
  expect(username.textContent).toBe("alex");
  expect(screen.queryByRole("textbox", { name: "Username" })).toBeNull();
});

test("connected assistants list their source and permissions, and Disconnect asks first", async () => {
  server.connections = [CONNECTION, { ...CONNECTION, clientId: "dcr-client", client: { kind: "self_described", name: "Self named" }, scopes: ["read"], mayRefresh: false }];
  mount();
  const list = await screen.findByRole("list", { name: "Connected assistants" });
  const items = within(list).getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    expect.stringContaining("assistant.example"),
    expect.stringContaining("Name supplied by the client"),
  ]);
  expect(within(items[0] ?? document.body).getByRole("group", { name: "Permissions" }).textContent).toBe("readwritestays connected");
  fireEvent.click(within(list).getByRole("button", { name: "Disconnect Example assistant" }));
  const confirm = await screen.findByRole("alertdialog");
  expect(confirm.textContent).toContain("It stops at its next request.");
  expect(server.requests.some((request) => request.path.endsWith("/disconnect"))).toBe(false);
  fireEvent.click(within(confirm).getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(within(screen.getByRole("list", { name: "Connected assistants" })).getAllByRole("listitem")).toHaveLength(1));
  expect(server.requests.filter((request) => request.method === "DELETE").map((request) => request.path))
    .toEqual([`/api/v1/oauth/connections/${encodeURIComponent(CONNECTION.clientId)}`]);
});

test("no connected assistants says how to connect one", async () => {
  mount();
  expect(await screen.findByText("No connected assistants.")).toBeTruthy();
});

test("a logout refusal stays in the confirmation and can be retried", async () => {
  server.logoutFailure = true;
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Log out everywhere" }));
  const confirm = await screen.findByRole("alertdialog");
  fireEvent.click(within(confirm).getByRole("button", { name: "Log out everywhere" }));
  expect((await within(confirm).findByRole("alert")).textContent).toBe("Could not end browser sessions.");
  expect(server.loggedOutEverywhere).toBe(0);
  server.logoutFailure = false;
  fireEvent.click(within(confirm).getByRole("button", { name: "Log out everywhere" }));
  await waitFor(() => expect(server.loggedOutEverywhere).toBe(1));
});


test("phone keys show their details and a working revoke action without a table", async () => {
  wideScreen = false;
  mount();
  const item = (await screen.findByText("iPhone")).closest("li");
  if (!item) throw new Error("Missing phone key item");
  expect(screen.queryByRole("table")).toBeNull();
  for (const text of ["read", "write", "Created", "Last used", "Expires", "1 Dec 2026"]) {
    expect(within(item).getByText(text)).toBeTruthy();
  }
  fireEvent.click(within(item).getByRole("button", { name: "Revoke iPhone" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(writes()).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Revoke" }));
  expect(await screen.findByText("Revoked")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Revoke iPhone" })).toBeNull();
  await expectNoSeriousAxeViolations(document.body);
});

test("empty password fields show linked inline errors without sending a request", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Change password" }));
  fireEvent.click(screen.getByRole("button", { name: "Save password" }));
  for (const [label, message] of [
    ["Current password", "Enter your current password."],
    ["New password", "Enter a new password."],
    ["Confirm new password", "Confirm your new password."],
  ]) {
    if (!label || !message) throw new Error("Missing error fixture");
    const field = screen.getByLabelText(label);
    const error = screen.getByText(message);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")?.split(" ")).toContain(error.id);
  }
  expect(writes()).toEqual([]);
  await expectNoSeriousAxeViolations(document.body);
});

test.each([5, 7, 129])("a %i-character new password shows an inline range error", async (length) => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Change password" }));
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "devpassword" } });
  const input = screen.getByLabelText("New password");
  fireEvent.change(input, { target: { value: "x".repeat(length) } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: "x".repeat(length) } });
  fireEvent.click(screen.getByRole("button", { name: "Save password" }));
  expect(await screen.findByText("Use 8 to 128 characters.")).toBeTruthy();
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(writes()).toEqual([]);
});

test.each([8, 128])("a %i-character new password can be saved", async (length) => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Change password" }));
  fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "devpassword" } });
  const password = "x".repeat(length);
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Confirm new password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Save password" }));
  expect(await screen.findByText("Password changed. Other browser sessions have ended.")).toBeTruthy();
  expect(writes()).toEqual([{ method: "PUT", path: "/api/v1/users/me/password", body: { currentPassword: "devpassword", newPassword: password } }]);
});

function peopleWrites() {
  return writes().filter((request) => request.path.startsWith("/api/v1/admin/users"));
}

test("an admin sees every person with role and login state, and the panel passes axe", async () => {
  mount();
  const list = await screen.findByRole("list", { name: "People" });
  const [alex, imported] = within(list).getAllByRole("listitem");
  if (!alex || !imported) throw new Error("missing people");
  expect(within(alex).getByText("(you)")).toBeTruthy();
  expect(within(alex).getByText("Admin")).toBeTruthy();
  expect(within(imported).getByText("Cannot log in")).toBeTruthy();
  expect(within(imported).getByText("person2")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add person" })).toBeTruthy();
  await expectNoSeriousAxeViolations(list);
});

test("a member is told who manages logins, and sees no admin action or error", async () => {
  server.peopleAnswer = "member";
  mount();
  expect(await screen.findByText("Only an admin adds people, renames them or resets passwords. Ask an admin of this household.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add person" })).toBeNull();
  expect(screen.queryByText("Could not load people.")).toBeNull();
});

test("an unreachable server is an error with a retry, not the member explanation", async () => {
  server.peopleAnswer = "unreachable";
  mount();
  expect(await screen.findByText("Could not load people.")).toBeTruthy();
  expect(screen.queryByText(/Only an admin adds people/)).toBeNull();
  server.peopleAnswer = "admin";
  fireEvent.click(within(screen.getByText("Could not load people.").closest("[role=alert]") ?? document.body).getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("list", { name: "People" })).toBeTruthy();
});

async function openAddPerson() {
  fireEvent.click(await screen.findByRole("button", { name: "Add person" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText("Username"), { target: { value: " Riya " } });
  fireEvent.change(within(dialog).getByLabelText("Display name"), { target: { value: "Riya S" } });
  fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "riya fixture pass" } });
  fireEvent.change(within(dialog).getByLabelText("Confirm password"), { target: { value: "riya fixture pass" } });
  return dialog;
}

test("adding a person defaults to member, explains both roles and sends one request", async () => {
  mount();
  const dialog = await openAddPerson();
  expect((within(dialog).getByRole("radio", { name: "Member" }) as HTMLElement).getAttribute("aria-checked")).toBe("true");
  expect(within(dialog).getByText("Both roles share the ledger.")).toBeTruthy();
  const submit = within(dialog).getByRole("button", { name: "Add person" });
  fireEvent.click(submit);
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(peopleWrites()).toEqual([{ method: "POST", path: "/api/v1/admin/users", body: { username: "riya", name: "Riya S", password: "riya fixture pass", role: "member" } }]);
  expect(await screen.findByText("Riya S")).toBeTruthy();
});

test("adding a person shows the saved username live and refuses an over-long one instead of cutting it", async () => {
  mount();
  const dialog = await openAddPerson();
  const username = within(dialog).getByLabelText("Username");
  expect(username.hasAttribute("maxlength")).toBe(false);
  expect(within(dialog).getByLabelText("Display name").hasAttribute("maxlength")).toBe(false);
  expect(within(dialog).getByText("Saved as: riya")).toBeTruthy();
  expect(username.getAttribute("aria-describedby")).toBe("add-username-help add-username-saved");
  fireEvent.change(username, { target: { value: "X".repeat(33) } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add person" }));
  expect(await within(dialog).findByText("A username has at most 32 characters.")).toBeTruthy();
  expect(peopleWrites()).toEqual([]);
});

test("a lost add answer shows the observed row and never sends the person again", async () => {
  server.loseNextAnswer = true;
  mount();
  const dialog = await openAddPerson();
  fireEvent.click(within(dialog).getByRole("button", { name: "Add person" }));
  const observed = await within(dialog).findByRole("status", { name: "Observed person" });
  expect(observed.textContent).toContain("Riya S");
  expect(observed.textContent).toContain("cannot tell whether this request created it or which password works");
  expect(within(dialog).getByRole("button", { name: "Add person" }).hasAttribute("disabled")).toBe(true);
  expect(within(dialog).queryByLabelText("Password")).toBeNull();
  expect(peopleWrites()).toHaveLength(1);
  expect(server.requests.filter((request) => request.method === "GET" && request.path === "/api/v1/admin/users").length).toBeGreaterThan(1);
});

test("closing the add dialog forgets the typed passwords but a refusal keeps the other fields", async () => {
  mount();
  let dialog = await openAddPerson();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Add person" }));
  dialog = await screen.findByRole("dialog");
  expect((within(dialog).getByLabelText("Password") as HTMLInputElement).value).toBe("");
  expect((within(dialog).getByLabelText("Username") as HTMLInputElement).value).toBe("");
  fireEvent.change(within(dialog).getByLabelText("Username"), { target: { value: "x" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Add person" }));
  expect(await within(dialog).findByText("A username needs at least 3 characters.")).toBeTruthy();
  expect(within(dialog).getByLabelText("Username").getAttribute("aria-describedby")).toBe("add-username-help add-username-error");
  expect(peopleWrites()).toEqual([]);
});

test("a rename explains bank-message matching and keeps an unchanged username", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Rename Alex" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/A change applies to bank messages read after it/)).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Display name"), { target: { value: "Alex K" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(peopleWrites()).toEqual([{ method: "PATCH", path: "/api/v1/admin/users/u1", body: { name: "Alex K", username: "alex" } }]);
});

test("resetting a password says sessions end and keys survive, and clears the fields", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Reset password for Person 2" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Every browser logged in as Person 2 logs out. Their API keys keep working.")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "new fixture pass" } });
  fireEvent.change(within(dialog).getByLabelText("Confirm password"), { target: { value: "new fixture pass" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Reset password" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(peopleWrites()).toEqual([{ method: "POST", path: "/api/v1/admin/users/p2/password", body: { password: "new fixture pass" } }]);
});

test("resetting your own password ends this browser's session", async () => {
  mount();
  const ended = vi.fn();
  window.addEventListener("worthnook:unauthorized", ended);
  fireEvent.click(await screen.findByRole("button", { name: "Reset password for Alex" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Every browser logged in as you logs out, this one too. Your API keys keep working.")).toBeTruthy();
  fireEvent.change(within(dialog).getByLabelText("Password"), { target: { value: "new fixture pass" } });
  fireEvent.change(within(dialog).getByLabelText("Confirm password"), { target: { value: "new fixture pass" } });
  server.peopleAnswer = "session_ended";
  fireEvent.click(within(dialog).getByRole("button", { name: "Reset password" }));
  await waitFor(() => expect(ended).toHaveBeenCalled());
  window.removeEventListener("worthnook:unauthorized", ended);
  expect(peopleWrites()).toEqual([{ method: "POST", path: "/api/v1/admin/users/u1/password", body: { password: "new fixture pass" } }]);
});
