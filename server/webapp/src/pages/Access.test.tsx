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
  vi.stubGlobal("confirm", () => true);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const user = { id: "u", username: "sam", name: "Sam", role: "owner" };
const signedIn = { ...authStatus, user, hasPassword: true };
const signedOut = { ...authStatus, loggedIn: false, owner: undefined };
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
    await click("Sign in with Passkey");
    await screen.findByText("/overview");
    expect(calls.find(c => c.path.endsWith("/verify"))?.body).toEqual({ challengeId: "challenge", response: { id: "assertion" } });
  } else {
    await click("Use a recovery code");
    fill("Username", "sam");
    fill("Recovery code", recoveryCodes[0]!);
    await click("Sign in with recovery code");
    await screen.findByText("/settings#security");
    expect(calls.find(c => c.path.endsWith("/recovery/login"))?.body).toEqual({ username: "sam", code: recoveryCodes[0] });
  }
});

test.each(["setup", "invite"])("%s keeps codes visible through passkey registration until Continue", async mode => {
  const invite = mode === "invite";
  let created = false;
  const calls = mockServer({
    "GET /api/v1/auth/status": () => created ? signedIn : { ...signedOut, setupRequired: !invite },
    "GET /api/v1/auth/invites/link": { valid: true, role: "member" },
    [invite ? "POST /api/v1/auth/invites/link/accept" : "POST /api/v1/auth/setup"]: () => {
      created = true;
      return { user, recoveryCodes };
    },
    ...registration,
  });
  renderPage("*", <Routes>
    <Route path="/setup" element={<SetupPage />} />
    <Route path="/invite/:token" element={<InviteAcceptPage />} />
    <Route path="/overview" element={<Destination />} />
  </Routes>, invite ? "/invite/link" : "/setup");
  await screen.findByLabelText("Username");
  fill("Username", "sam");
  fill("Display name", "Sam");
  fill("Password", "fixture password");
  fill("Confirm password", "fixture password");
  await click("Create login");
  await click("Copy recovery codes");
  expect(copy).toHaveBeenCalledWith(recoveryCodes.join("\n"));
  await click("Add a Passkey (Touch ID / Face ID)");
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

test("an expired invitation does not offer account creation", async () => {
  mockServer({ "GET /api/v1/auth/invites/link": { valid: false } });
  renderPage("/invite/:token", <InviteAcceptPage />, "/invite/link");
  await screen.findByText(/invitation has expired/);
  expect(screen.queryByLabelText("Username")).toBeNull();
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
  expect(screen.queryByText("Add agent")).toBeNull();
  expect(calls.some(c => c.path.includes("tokens"))).toBe(false);
  expect(screen.getByRole("button", { name: "Delete" }).hasAttribute("disabled")).toBe(true);
  await click("Rename");
  fill("Passkey name", "Laptop");
  await click("Save name");
  await screen.findByText("Laptop");
  await click("Regenerate recovery codes");
  await screen.findByText(recoveryCodes[0]!);
  await click("Hide codes");
  expect(screen.queryByText(recoveryCodes[0]!)).toBeNull();
});

test("older sessions can confirm their password to add a passkey", async () => {
  const calls = mockServer({
    ...settings, ...registration,
    "POST /api/v1/auth/passkeys/register/options": (call: Call) =>
      (call.body as { currentPassword?: string }).currentPassword ? ceremony :
        Response.json({ code: "reauth_required", error: "Sign in again." }, { status: 403 }),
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
  const url = "https://home.example/app/invite/link";
  let pending = false;
  const calls = mockServer({
    ...settings,
    "GET /api/v1/auth/members": () => ({ members: [], invites: pending ? [invite] : [] }),
    "POST /api/v1/auth/invites": () => { pending = true; return { ...invite, url }; },
    "DELETE /api/v1/auth/invites/i": () => { pending = false; return {}; },
  });
  renderPage("/settings", <SettingsPage />, "/settings#household");
  await click("Invite member");
  fill("Label (optional)", "Guest");
  await click("Create invite link");
  await click("Copy invite link");
  expect(copy).toHaveBeenCalledWith(url);
  expect(calls.find(c => c.method === "POST")?.body).toEqual({ label: "Guest", role: "member", expiresInDays: 7 });
  await click("Revoke invite");
  await waitFor(() => expect(screen.queryByText(url)).toBeNull());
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
  await click("Pause");
  await screen.findByText("Paused");
  await click("Resume");
  await screen.findByText("Active");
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

  await click("Pause");
  await screen.findByText("Paused");
  await click("Edit");
  expect((screen.getByLabelText("Usual account") as HTMLSelectElement).value).toBe("card");
  fireEvent.click(screen.getByRole("checkbox", { name: "Card" }));
  fill("Largest expense (₹)", "500");
  await click("Save");
  await screen.findByText(/up to ₹500/);
  expect(sent("PATCH", "/e")).toEqual([{ paused: true }, { name: "Chat", accountIds: ["bank"], maxAmountCents: 500_00 }]);

  await click("Undo everything it added");
  await screen.findByText("1 expense stayed because somebody changed it.");
  await screen.findByText("2 expenses added by Chat removed");
  await click("Undo");
  await waitFor(() => expect(calls.find(call => call.path === "/api/v1/changes/undo")?.body).toEqual({ id: 9 }));
  await click("Revoke");
  await waitFor(() => expect(screen.queryByText("Chat")).toBeNull());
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
