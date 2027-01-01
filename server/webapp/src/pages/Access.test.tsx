/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Call, authStatus, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { LoginPage } from "./LoginPage";
import { InviteAcceptPage, SetupPage } from "./SetupPage";
import { SettingsPage } from "./SettingsPage";

vi.mock("@simplewebauthn/browser", () => ({
  browserSupportsWebAuthn: () => true,
  startAuthentication: async () => ({ id: "assertion" }),
  startRegistration: async () => ({ id: "created" }),
}));

const copy = vi.fn();
beforeEach(() => {
  stubMatchMedia();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const user = { id: "u", username: "sam", name: "Sam", role: "owner" };
const signedIn = { ...authStatus, user, hasPassword: true };
const signedOut = { ...authStatus, loggedIn: false, hasPasskeys: true, owner: undefined };
const recoveryCodes = Array.from({ length: 8 }, (_, i) => "ABCD-EFGH-JKLM-XYZ" + (i + 2));
const ceremony = { options: { challenge: "nonce" }, challengeId: "challenge" };
const registration = {
  "POST /api/v1/auth/passkeys/register/options": ceremony,
  "POST /api/v1/auth/passkeys/register/verify": { id: "new" },
};

function Destination() {
  const location = useLocation();
  return <p>{location.pathname + location.hash}</p>;
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
async function click(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}

test.each(["passkey", "recovery"])("login by %s refreshes the session and opens the intended page", async mode => {
  let loggedIn = false;
  const finish = () => { loggedIn = true; return { user }; };
  const calls = mockServer({
    "GET /api/v1/auth/status": () => loggedIn ? signedIn : signedOut,
    "POST /api/v1/auth/passkeys/login/options": ceremony,
    "POST /api/v1/auth/passkeys/login/verify": finish,
    "POST /api/v1/auth/recovery/login": finish,
  });
  renderPage("*", <Routes><Route path="/login" element={<LoginPage />} /><Route path="*" element={<Destination />} /></Routes>, "/login");
  if (mode === "passkey") {
    await click("Log in with a passkey");
    await screen.findByText("/overview");
    expect(calls.find(c => c.path.endsWith("/verify"))?.body).toEqual({ challengeId: "challenge", response: { id: "assertion" } });
  } else {
    await click("Forgot your password? Use a recovery code");
    fill("Username", "sam");
    fill("Recovery code", recoveryCodes[0]!);
    await click("Log in with recovery code");
    await screen.findByText("/settings#security");
    expect(calls.find(c => c.path.endsWith("/recovery/login"))?.body).toEqual({ username: "sam", code: recoveryCodes[0] });
  }
});

test.each(["setup", "invite"])("%s keeps codes visible through passkey registration until Continue", async mode => {
  const invite = mode === "invite";
  let created = false;
  const calls = mockServer({
    "GET /api/v1/auth/status": () => created ? signedIn : { ...signedOut, setupRequired: !invite },
    "POST /api/v1/auth/invites/check": { valid: true, role: "member", invitedBy: "Neha" },
    [invite ? "POST /api/v1/auth/invites/accept" : "POST /api/v1/auth/setup"]: () => {
      created = true;
      return { user, recoveryCodes };
    },
    ...registration,
  });
  renderPage("*", <Routes>
    <Route path="/setup" element={<SetupPage />} />
    <Route path="/invite/:token?" element={<InviteAcceptPage />} />
    <Route path="/overview" element={<Destination />} />
  </Routes>, invite ? "/invite#link" : "/setup");
  await screen.findByLabelText("Username");
  fill("Username", "sam");
  fill("Display name", "Sam");
  fill("Password", "fixture password");
  fill("Confirm password", "fixture password");
  await click("Create login");
  await click("Copy recovery codes");
  expect(copy).toHaveBeenCalledWith(recoveryCodes.join("\n"));
  await click("Add a passkey (fingerprint, face or PIN)");
  await screen.findByText("Passkey added.");
  for (const code of recoveryCodes) expect(screen.getByText(code)).toBeTruthy();
  expect(calls.find(c => c.path.endsWith("/verify"))?.body).toEqual({ challengeId: "challenge", response: { id: "created" } });
  await click("Continue to Worthnook");
  await screen.findByText("/overview");
  expect(screen.queryByText(recoveryCodes[0]!)).toBeNull();
});

test.each([[200, null], [409, /Could not set the currency/]])("setup saves the chosen currency and the browser's time zone, and says so if it could not (%s)", async (status, warning) => {
  let created = false;
  const calls = mockServer({
    "GET /api/v1/auth/status": () => created ? signedIn : { ...signedOut, setupRequired: true, currencyLocked: false, timezone: "Pacific/Kiritimati" },
    "POST /api/v1/auth/setup": () => { created = true; return { user, recoveryCodes }; },
    "PATCH /api/v1/settings": () => Response.json({}, { status }),
  });
  renderPage("/setup", <SetupPage />);
  await screen.findByLabelText("Username");
  fill("Username", "sam");
  fill("Display name", "Sam");
  fill("Password", "fixture password");
  fill("Confirm password", "fixture password");
  fill("Currency", "USD");
  await click("Create login");
  await screen.findByText(recoveryCodes[0]!);
  expect(calls.find(c => c.method === "PATCH")?.body).toEqual({
    currencyCode: "USD", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  if (warning) expect(screen.getByText(warning)).toBeTruthy();
  else expect(screen.queryByText(/Could not set/)).toBeNull();
});

test.each(["/invite#link", "/invite/link"])("%s sends its token in the body, never in an address", async (address) => {
  const calls = mockServer({ "GET /api/v1/auth/status": signedOut, "POST /api/v1/auth/invites/check": { valid: true, role: "member", invitedBy: "Neha" } });
  renderPage("/invite/:token?", <InviteAcceptPage />, address);
  await screen.findByLabelText("Username");
  expect(calls.find(c => c.path.endsWith("/check"))?.body).toEqual({ token: "link" });
});

test("an expired invitation does not offer account creation", async () => {
  mockServer({ "GET /api/v1/auth/status": signedOut, "POST /api/v1/auth/invites/check": { valid: false, reason: "expired", message: "This invite link has expired." } });
  renderPage("/invite/:token?", <InviteAcceptPage />, "/invite#link");
  await screen.findByText("This invite link has expired.");
  expect(screen.queryByLabelText("Username")).toBeNull();
});

test.each([[signedIn, "You’re already in"], [signedOut, "Join Worthnook"]])("a used invite link opens the app for somebody logged in, and says so to anyone else", async (status, heading) => {
  mockServer({ "GET /api/v1/auth/status": status, "POST /api/v1/auth/invites/check": { valid: false, reason: "used", message: "This invite link was already used." } });
  renderPage("/invite/:token?", <InviteAcceptPage />, "/invite#link");
  await screen.findByText(/^This invite link was already used/);
  expect((await screen.findByRole("heading")).textContent).toBe(heading);
  expect(screen.getByRole("link", { name: status === signedIn ? "Open Worthnook" : "Log in" }).getAttribute("href")).toBe(status === signedIn ? "/overview" : "/login");
});

test("an invite says who sent it and that everything is shared, and a taken username keeps the passwords", async () => {
  mockServer({
    "GET /api/v1/auth/status": signedOut,
    "POST /api/v1/auth/invites/check": { valid: true, role: "member", invitedBy: "Neha" },
    "POST /api/v1/auth/invites/accept": () => Response.json({ error: "That username is taken. Choose another.", code: "username_taken" }, { status: 409 }),
  });
  renderPage("/invite/:token?", <InviteAcceptPage />, "/invite#link");
  await screen.findByText(/^Neha invited you to a shared household budget\. Everyone in it sees and can change all of it/);
  fill("Username", "Sam K");
  expect(screen.queryByText(/You will log in as/)).toBeNull();
  fill("Username", "Sam");
  screen.getByText("You will log in as: sam");
  fill("Display name", "Sam");
  fill("Password", "fixture password");
  fill("Confirm password", "fixture password");
  await click("Create login");
  await screen.findByText("That username is taken. Choose another.");
  for (const label of ["Password", "Confirm password"]) expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe("fixture password");
});

const settings = {
  "GET /api/v1/auth/status": signedIn,
  "GET /api/v1/auth/members": { members: [{ ...user, passkeyCount: 1, hasPassword: true }], invites: [] },
  "GET /api/v1/auth/passkeys": { passkeys: [{ id: "p", name: "Phone", createdAt: 0, lastUsedAt: null }] },
  "GET /api/v1/tokens": { tokens: [] },
  "GET /api/v1/tokens/expenses": { tokens: [] },
};

test("a member can rename their passkey and regenerate codes without owner controls", async () => {
  let name = "Phone";
  const calls = mockServer({
    ...settings,
    "GET /api/v1/auth/status": { ...signedIn, user: { ...user, role: "member" }, hasPassword: false },
    "GET /api/v1/auth/passkeys": () => ({ passkeys: [{ id: "p", name, createdAt: 0 }] }),
    "PATCH /api/v1/auth/passkeys/p": (call: Call) => { name = (call.body as { name: string }).name; return {}; },
    "POST /api/v1/auth/recovery/regenerate": { recoveryCodes },
  });
  renderPage("/settings", <SettingsPage />, "/settings#security");
  await screen.findByText("Phone");
  expect(screen.queryByText("Invite member")).toBeNull();
  for (const name of ["Agents", "Apps"]) expect(screen.queryByRole("link", { name })).toBeNull();
  expect(calls.some(c => c.path.includes("tokens"))).toBe(false);
  expect(screen.getByRole("button", { name: "Delete Phone" }).hasAttribute("disabled")).toBe(true);
  await click("Rename Phone");
  fill("Passkey name", "Laptop");
  await click("Save name");
  await screen.findByText("Laptop");
  await click("Regenerate recovery codes");
  await click("Replace codes");
  await screen.findByText(recoveryCodes[0]!);
  await click("Hide codes");
  expect(screen.queryByText(recoveryCodes[0]!)).toBeNull();
});

test("older sessions can confirm their password to add a passkey", async () => {
  const calls = mockServer({
    ...settings, ...registration,
    "POST /api/v1/auth/passkeys/register/options": (call: Call) =>
      (call.body as { currentPassword?: string }).currentPassword ? ceremony :
        Response.json({ code: "reauth_required", error: "Log in again." }, { status: 403 }),
  });
  renderPage("/settings", <SettingsPage />, "/settings#security");
  await click("Add passkey");
  await screen.findByLabelText("Confirm current password");
  fill("Confirm current password", "fixture password");
  await click("Add passkey");
  await waitFor(() => expect(calls.find(c => c.path.endsWith("/verify"))?.body).toMatchObject({ currentPassword: "fixture password" }));
});

test("an owner can create, copy and revoke an invitation", async () => {
  const invite = { id: "i", role: "member", label: "Guest", expiresAt: Date.now() + 60000 };
  const url = "https://home.example/app/invite#link";
  let pending = false;
  const calls = mockServer({
    ...settings,
    "GET /api/v1/auth/members": () => ({ members: [], invites: pending ? [invite] : [] }),
    "POST /api/v1/auth/invites": () => { pending = true; return { ...invite, url }; },
    "DELETE /api/v1/auth/invites/i": () => { pending = false; return {}; },
  });
  renderPage("/settings", <SettingsPage />, "/settings#household");
  await click("Invite member");
  fill("Who is it for? (optional)", "Guest");
  await click("Create invite link");
  await click("Copy invite link");
  expect(copy).toHaveBeenCalledWith(url);
  expect(calls.find(c => c.method === "POST")?.body).toEqual({ label: "Guest", role: "member", expiresInDays: 7 });
  await click("Cancel invite for Guest");
  await waitFor(() => expect(screen.queryByText(url)).toBeNull());
});

test("an invite link that only works on this computer says so", async () => {
  mockServer({ ...settings, "POST /api/v1/auth/invites": { id: "i", role: "member", label: null, expiresAt: 0, url: "http://localhost:8787/app/invite#link" } });
  renderPage("/settings", <SettingsPage />, "/settings#household");
  await click("Invite member");
  await click("Create invite link");
  await screen.findByText("This link only works on this computer.");
});

test("a member is removed only after the app's own question, by name", async () => {
  const calls = mockServer({
    ...settings,
    "GET /api/v1/auth/members": { members: [{ ...user, passkeyCount: 0, hasPassword: true }, { ...user, id: "r", username: "ravi", name: "Ravi", role: "member", passkeyCount: 0, hasPassword: true }] },
    "DELETE /api/v1/auth/members/r": {},
  });
  const removed = () => calls.filter(call => call.method === "DELETE").map(call => call.path);
  renderPage("/settings", <SettingsPage />, "/settings#household");
  await screen.findByText("@ravi · Password");
  await click("Remove Ravi");
  await screen.findByRole("alertdialog", { name: "Remove Ravi?" });
  await click("Cancel");
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(removed()).toEqual([]);
  await click("Remove Ravi");
  await click("Remove");
  await waitFor(() => expect(removed()).toEqual(["/api/v1/auth/members/r"]));
});

test("a token a restore paused says why", async () => {
  mockServer({ ...settings, "GET /api/v1/tokens": { tokens: [{ id: "t", name: "Desktop", scope: "full", paused: true, pausedByRestore: true, expiresAt: null, lastUsedAt: null }] } });
  renderPage("/settings", <SettingsPage />, "/settings#agents");
  await screen.findByText("Full access · Paused when a backup was restored · Never used");
});

test.each(["read-only", "full"])("create a %s MCP token, copy the matching configuration, pause, resume and revoke", async scope => {
  const url = "https://home.example/api/v1/mcp" + (scope === "full" ? "" : "/read-only");
  const config = { mcpServers: { worthnook: { type: "http", url, headers: { Authorization: "Bearer secret" } } } };
  let active = false;
  const token = { id: "t", prefix: "wnk_", name: "Desktop", scope, paused: false, expiresAt: null };
  const calls = mockServer({
    ...settings,
    "GET /api/v1/tokens": () => ({ tokens: active ? [{ ...token }] : [] }),
    "POST /api/v1/tokens": () => { active = true; return { ...token, token: "secret", config }; },
    "PATCH /api/v1/tokens/t": (call: Call) => { token.paused = (call.body as { paused: boolean }).paused; return token; },
    "DELETE /api/v1/tokens/t": () => { active = false; return {}; },
  });
  renderPage("/settings", <SettingsPage />, "/settings#agents");
  await click("Add agent");
  fill("Agent name", "Desktop");
  fill("Access", scope);
  await click("Create token");
  await click("Copy command");
  const prompt = `bash -c 'read -rsp "Paste token: " WORTHNOOK_TOKEN && echo && test -n "$WORTHNOOK_TOKEN" && `;
  expect(copy).toHaveBeenCalledWith(prompt + `claude mcp add --transport http --scope user worthnook "${url}" --header "Authorization: Bearer $WORTHNOOK_TOKEN"'`);
  fill("Set up", "Codex");
  expect(screen.queryByText(/claude mcp add/)).toBeNull();
  await click("Copy command");
  expect(copy).toHaveBeenCalledWith(prompt + `export WORTHNOOK_TOKEN && codex mcp add worthnook --url "${url}" --bearer-token-env-var WORTHNOOK_TOKEN && exec codex'`);
  fill("Set up", "Other clients");
  await click("Copy MCP JSON");
  expect(copy).toHaveBeenCalledWith(JSON.stringify(config, null, 2));
  expect(calls.find(c => c.method === "POST")?.body).toEqual({ name: "Desktop", scope, expiresAt: null });
  await click("Hide token");
  expect(screen.queryByText("secret")).toBeNull();
  await click("Pause Desktop");
  await screen.findByText("Paused");
  await click("Resume Desktop");
  await screen.findByText("Active");
  await click("Revoke Desktop");
  await click("Revoke");
  await waitFor(() => expect(screen.queryByText("Desktop")).toBeNull());
});

test("an agent that only adds expenses is created for a person with its accounts and limit, then edited, undone and revoked", async () => {
  const account = { kind: "checking", archived: false, balanceCents: 0 };
  let tokens: Record<string, unknown>[] = [];
  const calls = mockServer({
    ...settings,
    "GET /api/v1/auth/members": { members: [user, { ...user, id: "r", username: "ravi", name: "Ravi", role: "member" }], invites: [] },
    "GET /api/v1/accounts": { accounts: [{ ...account, id: "bank", name: "Bank" }, { ...account, id: "card", name: "Card" }, { ...account, id: "old", name: "Old", archived: true }] },
    "GET /api/v1/tokens/expenses": () => ({ tokens }),
    "POST /api/v1/tokens/expenses": ({ body }: Call) => {
      tokens = [{ ...body as object, id: "e", person: "Ravi", paused: false, lastUsedAt: null, addedToday: 3 }];
      return { id: "e", token: "secret", config: { mcpServers: { worthnook: { url: "https://home.example/api/v1/mcp/add" } } } };
    },
    "PATCH /api/v1/tokens/expenses/e": ({ body }: Call) => { tokens = [{ ...tokens[0], ...body as object }]; return tokens[0]; },
    "POST /api/v1/tokens/expenses/e/undo": { undone: 2, kept: [{ id: "t" }], changeId: 9 },
    "POST /api/v1/changes/undo": {},
    "DELETE /api/v1/tokens/expenses/e": () => { tokens = []; return {}; },
  });
  const sent = (method: string, path = "") => calls.filter(call => call.method === method && call.path === "/api/v1/tokens/expenses" + path).map(call => call.body);
  renderPage("/settings", <SettingsPage />, "/settings#agents");
  await click("Add agent");
  fill("Agent name", "Chat");
  fill("Access", "expenses");
  await screen.findByRole("option", { name: "Ravi" });
  fill("For", "r");
  fill("Largest expense (₹)", "20,000");
  await click("Create token");
  await screen.findByText("Choose at least one account.");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Bank" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Card" }));
  expect(screen.queryByRole("checkbox", { name: "Old" })).toBeNull();
  fill("Usual account", "card");
  await click("Create token");
  await screen.findByText(/Adds expenses for Ravi · up to ₹20,000(\.00)? each · Never used · 3 added today/);
  expect(sent("POST")).toEqual([{ name: "Chat", userId: "r", expiresAt: null, accountIds: ["card", "bank"], maxAmountCents: 20_000_00 }]);
  await click("Hide token");

  await click("Pause Chat");
  await screen.findByText("Paused");
  await click("Edit Chat");
  expect((screen.getByLabelText("Usual account") as HTMLSelectElement).value).toBe("card");
  fireEvent.click(screen.getByRole("checkbox", { name: "Card" }));
  fill("Largest expense (₹)", "500");
  await click("Save");
  await screen.findByText(/up to ₹500/);
  expect(sent("PATCH", "/e")).toEqual([{ paused: true }, { name: "Chat", accountIds: ["bank"], maxAmountCents: 500_00 }]);

  await click("Undo everything it added");
  await click("Undo expenses");
  await screen.findByText("1 expense stayed because somebody changed it.");
  await screen.findByText("2 expenses added by Chat removed");
  await click("Undo");
  await waitFor(() => expect(calls.find(call => call.path === "/api/v1/changes/undo")?.body).toEqual({ id: 9 }));
  await click("Revoke Chat");
  await click("Revoke");
  await waitFor(() => expect(screen.queryByText("Chat")).toBeNull());
});

const app = { id: "a", name: "Bill calendar", access: { bills: "change", reports: "read" }, paused: false, expiresAt: null, lastUsedAt: null, changesLeft: 0 };
const appsPath = "/api/v1/tokens/apps";

test("an app gets a token once and only the access chosen, with what each area shows, and can be given less", async () => {
  let apps: object[] = [];
  const calls = mockServer({
    ...settings,
    ["GET " + appsPath]: () => ({ apps }),
    ["POST " + appsPath]: ({ body }: Call) => { apps = [{ ...app, ...body as object }]; return { app: apps[0], token: "wnk_app_secret" }; },
    [`PATCH ${appsPath}/a`]: ({ body }: Call) => { apps = [{ ...apps[0], ...body as object }]; return { app: apps[0] }; },
  });
  const sent = (method: string) => calls.filter(call => call.method === method).map(call => call.body);
  renderPage("/settings", <SettingsPage />, "/settings#apps");
  await click("Add app");
  fill("App name", "Bill calendar");
  const shows = (label: string) => document.getElementById(screen.getByLabelText(label).getAttribute("aria-describedby")!)!.textContent;
  expect(shows("Reports")).toMatch(/payee and place, with their names. A total can be a single purchase/);
  expect(shows("Plan")).toMatch(/all your bank and cash money added up, what you spend in each category, the names of your cards, and what bills and cards you are paying off still need/);
  expect(shows("Accounts")).toMatch(/balances, last four digits/);
  expect(shows("Bills")).toMatch(/payee, amount, dates, notes/);
  await click("Create token");
  await screen.findByText("Choose at least one area.");
  expect(sent("POST")).toEqual([]);
  for (const label of ["Payees", "Reports"]) expect([...(screen.getByLabelText(label) as HTMLSelectElement).options].map(option => option.value)).toEqual(["", "read"]);
  fill("Reports", "read");
  expect(screen.queryByText(/moves figures in others/)).toBeNull();
  fill("Bills", "change");
  fill("Plan", "read");
  fill("Plan", "");
  screen.getByText(/moves figures in others/);
  await click("Create token");
  await screen.findByText("wnk_app_secret");
  expect(sent("POST")).toEqual([{ name: "Bill calendar", access: { bills: "change", reports: "read" }, expiresAt: null }]);
  await click("Copy token");
  expect(copy).toHaveBeenCalledWith("wnk_app_secret");
  expect(window.location.href + JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain("wnk_app_secret");
  await click("Hide token");
  expect(screen.queryByText("wnk_app_secret")).toBeNull();
  await screen.findByText("Changes bills · Reads reports · Never used");
  await click("Edit Bill calendar");
  fill("Bills", "read");
  await click("Save");
  await screen.findByText("Reads bills, reports · Never used");
  expect(sent("PATCH")).toEqual([{ name: "Bill calendar", access: { bills: "read", reports: "read" } }]);
});

test("removing an app says what is not undone, offers to pause and undo it in that order, and shows what stayed and why", async () => {
  let apps: Record<string, unknown>[] = [{ ...app, changesLeft: 3 }];
  const at = Date.UTC(2026, 6, 12, 12);
  const calls = mockServer({
    ...settings,
    ["GET " + appsPath]: () => ({ apps }),
    [`PATCH ${appsPath}/a`]: ({ body }: Call) => { apps = [{ ...apps[0], ...body as object }]; return { app: apps[0] }; },
    [`POST ${appsPath}/a/undo`]: () => {
      apps = [{ ...apps[0], changesLeft: 2 }];
      return { undone: 1, kept: [
        { id: 2, at, operation: "create_category", rows: [{ name: "Pets", before: null, after: {} }], code: "projection_invalid", reason: "Something added later depends on it." },
        { id: 1, at, operation: "create_bill", rows: [], code: "change_superseded", reason: "A later change touched the same data. Undo that one first." }] };
    },
    ["DELETE " + appsPath + "/a"]: () => { apps = []; return {}; },
  });
  renderPage("/settings", <SettingsPage />, "/settings#apps");
  await click("Remove Bill calendar");
  await screen.findByText(/^3 changes by Bill calendar are not undone\..*only one by one\.$/);
  await click("Pause and undo everything");
  await click("Undo changes");
  await screen.findByText("1 change undone. 2 changes stayed:");
  screen.getByText(/^Create category · Pets, .*2026\. Something added later depends on it\.$/);
  screen.getByText(/^Create bill, .*2026\. It was changed again since\.$/);
  expect(calls.filter(call => call.method !== "GET").map(call => `${call.method} ${call.path}`)).toEqual([`PATCH ${appsPath}/a`, `POST ${appsPath}/a/undo`]);
  await screen.findByText(/^2 changes by/);
  // It is paused now, so there is nothing left to pause.
  screen.getByRole("button", { name: "Undo everything" });
  await click("Remove and keep its changes");
  await waitFor(() => expect(screen.queryByText("Bill calendar")).toBeNull());
});

test("if an app can't be paused, nothing is undone", async () => {
  const calls = mockServer({
    ...settings, ["GET " + appsPath]: { apps: [{ ...app, changesLeft: 1 }] },
    [`PATCH ${appsPath}/a`]: () => Response.json({ error: "Could not pause.", code: "x" }, { status: 503 }),
  });
  renderPage("/settings", <SettingsPage />, "/settings#apps");
  await click("Remove Bill calendar");
  await click("Pause and undo everything");
  await click("Undo changes");
  await screen.findByText("Could not pause.");
  expect(calls.some(call => call.path.endsWith("/undo"))).toBe(false);
});

test("what an app changed is listed page by page, and one change can be undone", async () => {
  const change = (id: number) => ({ id, at: Date.UTC(2026, 6, 1) + id, operation: "create_bill", undone: id === 24, rows: [{ name: "Bill " + id, before: null, after: { amountCents: -id * 100 } }] });
  const all = Array.from({ length: 25 }, (_, i) => change(25 - i));
  const calls = mockServer({
    ...settings, ["GET " + appsPath]: { apps: [{ ...app, changesLeft: 24 }] },
    [`GET ${appsPath}/a/changes`]: ({ path }: Call) => {
      const before = Number(new URLSearchParams(path.split("?")[1]).get("before") ?? 99);
      return { changes: all.filter(({ id }) => id < before).slice(0, 20) };
    },
    "POST /api/v1/changes/undo": ({ body }: Call) => { all.find(({ id }) => id === (body as { id: number }).id)!.undone = true; return {}; },
  });
  renderPage("/settings", <SettingsPage />, "/settings#apps");
  await click("What it changed, Bill calendar");
  await screen.findByText("Create bill · Bill 25 ·", { exact: false });
  expect(screen.getAllByText("Undone").length).toBe(1);
  expect(screen.queryByText(/Bill 5 ·/)).toBeNull();
  await click("Show older");
  await screen.findByText(/Bill 1 ·/);
  expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  await click("Undo Create bill · Bill 25");
  await waitFor(() => expect(screen.getAllByText("Undone").length).toBe(2));
  expect(calls.filter(call => call.method === "POST").map(call => call.body)).toEqual([{ id: 25 }]);
});

test("a recovery session can reset a forgotten password without the old password", async () => {
  let recoverySession = true;
  const calls = mockServer({
    ...settings,
    "GET /api/v1/auth/status": () => ({ ...signedIn, recoverySession }),
    "POST /api/v1/auth/password": () => { recoverySession = false; return { ok: true }; },
  });
  renderPage("/settings", <SettingsPage />);
  await screen.findByLabelText("New password");
  expect(screen.queryByLabelText("Current password")).toBeNull();
  fill("New password", "new fixture password");
  fill("Confirm new password", "new fixture password");
  await click("Save password");
  await screen.findByText(/Password changed/);
  expect(calls.find(call => call.method === "POST")?.body).toEqual({ newPassword: "new fixture password" });
});

test("login offers no passkey on a server where nobody has one", async () => {
  mockServer({ "GET /api/v1/auth/status": { ...signedOut, hasPasskeys: false } });
  renderPage("/login", <LoginPage />);
  expect(await screen.findByRole("button", { name: "Log in" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Log in with a passkey" })).toBeNull();
});
