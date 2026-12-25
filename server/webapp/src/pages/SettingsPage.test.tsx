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
