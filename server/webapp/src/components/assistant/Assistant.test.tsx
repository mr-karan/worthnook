/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { authStatus, mockServer, renderPage, stubMatchMedia } from "@/test/harness";
import { Assistant } from "./Assistant";

function sseResponse(events: unknown[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

beforeEach(() => stubMatchMedia((query) => query === "(min-width: 1024px)"));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

test("a starter question streams an answer with the tool calls it made", async () => {
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus,
    "POST /api/v1/ai/ask": () => sseResponse([
      { type: "tool", name: "budget_plan", label: "budget_plan(2026-12)" },
      { type: "delta", text: "You have **₹12,500** " },
      { type: "delta", text: "ready to assign." },
      { type: "done", tools: ["budget_plan"] },
    ]),
  });
  renderPage("/", <Assistant open onOpenChange={() => undefined} />);

  fireEvent.click(await screen.findByRole("button", { name: "Where do I stand this month?" }));

  expect(await screen.findByText("budget_plan(2026-12)")).toBeTruthy();
  await waitFor(() => expect(screen.getByText(/ready to assign\./)).toBeTruthy());
  expect(screen.getByText("₹12,500").tagName).toBe("STRONG");
  const ask = calls.find((call) => call.path === "/api/v1/ai/ask");
  expect(ask?.body).toEqual({ messages: [{ role: "user", content: "Where do I stand this month?" }] });
});

test("a follow-up sends the earlier turns, and a stream error is shown", async () => {
  let turn = 0;
  const calls = mockServer({
    "GET /api/v1/auth/status": authStatus,
    "POST /api/v1/ai/ask": () => (turn++ === 0
      ? sseResponse([{ type: "delta", text: "₹3,000 on dining." }, { type: "done", tools: [] }])
      : sseResponse([{ type: "error", message: "The AI model provider rejected the request." }])),
  });
  renderPage("/", <Assistant open onOpenChange={() => undefined} />);
  const box = await screen.findByRole("textbox", { name: "Message the assistant" });

  fireEvent.change(box, { target: { value: "Dining this month?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("₹3,000 on dining.");
  fireEvent.change(box, { target: { value: "And last month?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));

  expect(await screen.findByText("The AI model provider rejected the request.")).toBeTruthy();
  expect(calls.filter((call) => call.path === "/api/v1/ai/ask")[1]?.body).toEqual({ messages: [
    { role: "user", content: "Dining this month?" },
    { role: "assistant", content: "₹3,000 on dining." },
    { role: "user", content: "And last month?" },
  ] });
});

test("with AI off the drawer says so and offers no prompt", async () => {
  mockServer({ "GET /api/v1/auth/status": { ...authStatus, aiEnabled: false } });
  renderPage("/", <Assistant open onOpenChange={() => undefined} />);
  expect(await screen.findByText("The assistant is off")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Message the assistant" })).toBeNull();
});
