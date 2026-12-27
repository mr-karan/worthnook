/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { authStatus, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { SettingsPage } from "./SettingsPage";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("month preview skips unchanged and invalid days and can retry without saving", async () => {
  stubMatchMedia();
  let attempts = 0;
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus,
    "GET /api/v1/month": () => ++attempts === 1 ? Response.json({}, { status: 503 }) : {
      startDate: "2026-12-03", endDate: "2027-01-02", next: { startDate: "2027-01-03", endDate: "2027-02-02" },
    },
  });
  renderPage("/settings", <SettingsPage />);
  const day = await screen.findByDisplayValue("1");
  await new Promise(resolve => setTimeout(resolve, 300));
  fireEvent.change(day, { target: { value: "29" } });
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(attempts).toBe(0);
  fireEvent.change(day, { target: { value: "3" } });
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await screen.findByText(/Next month:/);
  expect(calls.filter(c => c.path.startsWith("/api/v1/month")).map(c => c.path)).toEqual([
    "/api/v1/month?startDay=3", "/api/v1/month?startDay=3",
  ]);
  expect(calls.every(c => c.method === "GET")).toBe(true);
});

const server = {
  assistant: {
    enabled: true, ready: true, baseUrl: "https://openrouter.ai/api/v1", apiKey: "server", askModel: "claude", parseModel: "claude",
    answerTokens: 8000, timeoutSeconds: 60, parseEffort: "none", perMinute: 30, atOnce: 4,
  },
  alerts: { enabled: false, botToken: "none", chatId: "" },
  backups: { intervalHours: 24, keep: 14, lastAt: null },
};
const owner = { ...authStatus, authenticated: true, user: { id: "u", username: "karan", name: "Karan", role: "owner" as const } };
const base = "/api/v1/auth/server";

test("saving the assistant tests both models, shows which one failed and forgets the typed key", async () => {
  stubMatchMedia();
  const calls = mockServer({
    "GET /api/v1/auth/status": owner,
    [`GET ${base}`]: server,
    [`PUT ${base}/assistant`]: { ...server, assistant: { ...server.assistant, apiKey: "saved", askModel: "wrong" } },
    [`POST ${base}/assistant/test`]: { askError: "No such model.", parseError: null },
  });
  renderPage("/settings", <SettingsPage />, "/settings#assistant");
  fireEvent.change(await screen.findByLabelText("API key"), { target: { value: "typed" } });
  fireEvent.change(screen.getByLabelText("Model for questions"), { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
  await screen.findByText("No such model.");
  expect(screen.getByLabelText("Model for questions").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByLabelText("Model for Log expense").getAttribute("aria-invalid")).toBe(null);
  expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("");
  const { ready: _, ...sent } = server.assistant;
  expect(calls.find(c => c.method === "PUT")!.body).toEqual({ ...sent, apiKey: "typed", askModel: "wrong" });
});

test("a bad hidden limit opens its section and nothing is saved", async () => {
  stubMatchMedia();
  const calls = mockServer({ "GET /api/v1/auth/status": owner, [`GET ${base}`]: server });
  renderPage("/settings", <SettingsPage />, "/settings#assistant");
  fireEvent.change(await screen.findByLabelText("Wait for a reply"), { target: { value: "999" } });
  fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
  await screen.findByText("Enter a whole number from 1 to 300.");
  expect(screen.getByText("More limits").closest("details")!.open).toBe(true);
  expect(calls.every(c => c.method === "GET")).toBe(true);
});

test("alerts need only a bot token, and removing it turns them off", async () => {
  stubMatchMedia();
  const on = { ...server, alerts: { enabled: true, botToken: "saved", chatId: "22" } };
  const calls = mockServer({
    "GET /api/v1/auth/status": owner, [`GET ${base}`]: server,
    [`PUT ${base}/alerts`]: (call: { body?: unknown }) => (call.body as { enabled: boolean }).enabled ? on : server,
    [`POST ${base}/alerts/test`]: { error: null },
  });
  renderPage("/settings", <SettingsPage />, "/settings#alerts");
  fireEvent.change(await screen.findByLabelText("Bot token"), { target: { value: "1:abc" } });
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
  await screen.findByText("Saved. Check Telegram for the test message.");
  expect((screen.getByLabelText("Chat ID") as HTMLInputElement).value).toBe("22");
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await screen.findByText("Saved. Alerts are off.");
  expect(calls.filter(c => c.method === "PUT").map(c => c.body)).toEqual([
    { enabled: true, botToken: "1:abc", chatId: "" }, { enabled: false, botToken: null, chatId: "22" },
  ]);
});

test("the demo and household members have no server settings", async () => {
  stubMatchMedia();
  for (const status of [{ ...owner, demo: { username: "dev", password: "x" } }, { demo: undefined, ...owner, user: { ...owner.user, role: "member" as const } }]) {
    const calls = mockServer({ "GET /api/v1/auth/status": status });
    renderPage("/settings", <SettingsPage />);
    await screen.findByRole("link", { name: "Household" });
    expect(screen.queryByRole("link", { name: "Assistant" })).toBe(null);
    // A member still turns on notifications for their own phone, but never sees the bot.
    const alerts = screen.queryByRole("link", { name: "Alerts" });
    if (status.demo) expect(alerts).toBe(null);
    else {
      fireEvent.click(alerts!);
      await screen.findByRole("heading", { name: "Notifications on this device" });
      expect(screen.queryByRole("heading", { name: "Telegram" })).toBe(null);
    }
    expect(screen.queryByRole("heading", { name: "Backups" })).toBe(null);
    expect(calls.some(c => c.path.startsWith(base))).toBe(false);
    cleanup();
  }
});

test("the currency can be chosen until the ledger holds amounts", async () => {
  stubMatchMedia();
  const calls = mockServer({ "GET /api/v1/auth/status": { ...authStatus, currencyLocked: false }, "PATCH /api/v1/settings": {} });
  renderPage("/settings", <SettingsPage />);
  fireEvent.change(await screen.findByLabelText("Currency"), { target: { value: "JPY" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByText("Settings saved.");
  expect(calls.find(c => c.method === "PATCH")!.body).toEqual({ salaryDay: 1, timezone: "Asia/Kolkata", currencyCode: "JPY" });
});
