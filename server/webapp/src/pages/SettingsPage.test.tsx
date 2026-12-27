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

const ai = {
  enabled: true, ready: true, baseUrl: "https://openrouter.ai/api/v1", key: "server" as const,
  askModel: "claude", parseModel: "claude", answerTokens: 8000,
};
const owner = { ...authStatus, authenticated: true, user: { id: "u", username: "karan", name: "Karan", role: "owner" as const } };

test("saving the assistant tests both models, shows which one failed and forgets the typed key", async () => {
  stubMatchMedia();
  const calls = mockServer({
    "GET /api/v1/auth/status": owner,
    "GET /api/v1/auth/ai": ai,
    "PUT /api/v1/auth/ai": { ...ai, key: "saved", askModel: "wrong" },
    "POST /api/v1/auth/ai/test": { askError: "No such model.", parseError: null },
  });
  renderPage("/settings", <SettingsPage />, "/settings#assistant");
  fireEvent.change(await screen.findByLabelText("API key"), { target: { value: "typed" } });
  fireEvent.change(screen.getByLabelText("Model for questions"), { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
  await screen.findByText("No such model.");
  expect(screen.getByLabelText("Model for questions").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByLabelText("Model for Log expense").getAttribute("aria-invalid")).toBe(null);
  expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe("");
  const put = calls.find(c => c.method === "PUT")!;
  expect(put.body).toEqual({ enabled: true, baseUrl: ai.baseUrl, apiKey: "typed", askModel: "wrong", parseModel: "claude", answerTokens: 8000 });
});

test("the demo and household members have no assistant settings", async () => {
  stubMatchMedia();
  for (const status of [{ ...owner, demo: { username: "dev", password: "x" } }, { ...owner, user: { ...owner.user, role: "member" as const } }]) {
    mockServer({ "GET /api/v1/auth/status": status });
    renderPage("/settings", <SettingsPage />);
    await screen.findByRole("link", { name: "Household" });
    expect(screen.queryByRole("link", { name: "Assistant" })).toBe(null);
    cleanup();
  }
});
