/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

import { setActiveCurrencyMetadata, setCurrencyRegistry } from "@/lib/money";
import { expectNoSeriousAxeViolations } from "@/test/accessibility";
import { Assistant, ASSISTANT_SUGGESTIONS } from "./Assistant";

const state = vi.hoisted(() => ({ aiEnabled: true }));

vi.mock("@/hooks/useSession", () => ({ useSignedIn: () => true }));
vi.mock("@/api/users", () => ({ useUsers: () => ({ aiEnabled: state.aiEnabled }) }));
vi.mock("@/api/accounts", () => ({
  useAccounts: () => ({ data: [{ id: "hdfc", name: "HDFC", currencyCode: "INR" }] }),
}));
vi.mock("@/api/categories", () => ({
  useCategories: () => ({ data: [{ id: "dining", name: "Dining out" }] }),
}));

/** The chat endpoint is the panel's one boundary: each call answers with the next scripted stream. */
const replies: unknown[][] = [];
const sent: Array<{ messages: Array<{ role: string; parts: Array<Record<string, unknown>> }> }> = [];

function stream(chunks: unknown[]): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } });
}

const toolCall = (id: string, toolName: string, input: unknown) => [
  { type: "start-step" },
  { type: "tool-input-start", toolCallId: id, toolName },
  { type: "tool-input-available", toolCallId: id, toolName, input },
];
const text = (value: string) => [
  { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: value }, { type: "text-end", id: "t" },
];

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  setCurrencyRegistry([{ code: "INR", minorDigits: 2 }]);
  setActiveCurrencyMetadata("INR", 2);
});

beforeEach(() => {
  state.aiEnabled = true;
  replies.length = 0;
  sent.length = 0;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 1024px)", media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => true,
  }));
  vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    const next = replies.shift();
    if (!next) throw new Error("No scripted reply left");
    return stream(next);
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function Where() {
  return <p data-testid="where">{useLocation().pathname}{useLocation().search}</p>;
}

function renderPanel(onOpenLogExpense = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const onOpenChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/overview"]}>
        <Routes><Route path="*" element={<Where />} /></Routes>
        <Assistant open onOpenChange={onOpenChange} onOpenLogExpense={onOpenLogExpense} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { invalidate, onOpenChange };
}

function sentToolPart() {
  const assistant = sent.at(-1)?.messages.filter((message) => message.role === "assistant").at(-1);
  return assistant?.parts.find((part) => String(part.type).startsWith("tool-"));
}

test("without a model the panel explains setup and offers no prompt", async () => {
  state.aiEnabled = false;
  renderPanel();
  expect(screen.getByText("The assistant is off")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Message the assistant" })).toBeNull();
  await expectNoSeriousAxeViolations(document.body);
});

test("an empty conversation offers the four suggestions and Escape closes the panel", async () => {
  const { onOpenChange } = renderPanel();
  const group = screen.getByRole("group", { name: "Suggestions" });
  expect([...group.querySelectorAll("button")].map((button) => button.textContent)).toEqual(ASSISTANT_SUGGESTIONS);
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message the assistant" }));
  await expectNoSeriousAxeViolations(document.body);
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Message the assistant" }), { key: "Escape" });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test("a write waits for Approve, then the approval goes back to the server and the app refreshes", async () => {
  const { invalidate } = renderPanel();
  replies.push([
    { type: "start", messageId: "m1" },
    ...toolCall("c1", "record_transaction", { accountId: "hdfc", amountCents: -45000, date: "2026-10-15", payeeName: "Swiggy" }),
    { type: "tool-approval-request", approvalId: "a1", toolCallId: "c1", signature: "sig" },
    { type: "finish-step" }, { type: "finish", finishReason: "tool-calls" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Log 450 swiggy yesterday" }));

  await screen.findByText("Approve this change? Record a spend of ₹450.00 at Swiggy in HDFC on 2026-10-15.");
  expect(screen.getByText("Needs approval")).toBeTruthy();
  await act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  expect(sent).toHaveLength(1);
  await expectNoSeriousAxeViolations(document.body);

  replies.push([
    { type: "start", messageId: "m1" },
    { type: "tool-output-available", toolCallId: "c1", output: { guidance: "Tool result.", untrustedData: { transaction: { id: "t1" } } } },
    { type: "start-step" }, ...text("Logged."), { type: "finish-step" }, { type: "finish", finishReason: "stop" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sentToolPart()).toMatchObject({ type: "tool-record_transaction", state: "approval-responded", approval: { id: "a1", approved: true, signature: "sig" } });
  await screen.findByText("Logged.");
  expect(screen.getByText("You approved: Record a spend of ₹450.00 at Swiggy in HDFC on 2026-10-15.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  await waitFor(() => expect(invalidate).toHaveBeenCalled());
});

test("Decline sends a denial and the write never runs", async () => {
  const { invalidate } = renderPanel();
  replies.push([
    { type: "start", messageId: "m1" },
    ...toolCall("c1", "assign_budget", { categoryId: "dining", month: "2026-10", assignedCents: 500000 }),
    { type: "tool-approval-request", approvalId: "a1", toolCallId: "c1" },
    { type: "finish-step" }, { type: "finish", finishReason: "tool-calls" },
  ]);
  fireEvent.change(screen.getByRole("textbox", { name: "Message the assistant" }), { target: { value: "Put 5000 in dining" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Approve this change? Assign ₹5,000.00 to Dining out for 2026-10.");

  replies.push([
    { type: "start", messageId: "m1" },
    { type: "tool-output-denied", toolCallId: "c1" },
    { type: "start-step" }, ...text("Left it alone."), { type: "finish-step" }, { type: "finish", finishReason: "stop" },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Decline" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sentToolPart()).toMatchObject({ state: "approval-responded", approval: { id: "a1", approved: false } });
  await screen.findByText("Left it alone.");
  expect(screen.getByText("You declined: Assign ₹5,000.00 to Dining out for 2026-10.")).toBeTruthy();
  expect(invalidate).not.toHaveBeenCalled();
});

test("browser tools drive the app, say what they did and report back without approval", async () => {
  const openLog = vi.fn();
  renderPanel(openLog);
  replies.push([
    { type: "start", messageId: "m1" },
    ...toolCall("c1", "filter_activity", { categoryId: "dining", range: "month", flow: "spend" }),
    { type: "finish-step" }, { type: "finish", finishReason: "tool-calls" },
  ]);
  replies.push([
    { type: "start", messageId: "m1" },
    ...toolCall("c2", "open_log_expense", { text: "450 swiggy yesterday" }),
    { type: "finish-step" }, { type: "finish", finishReason: "tool-calls" },
  ]);
  replies.push([{ type: "start", messageId: "m1" }, { type: "start-step" }, ...text("Opened both."), { type: "finish-step" }, { type: "finish", finishReason: "stop" }]);
  fireEvent.click(screen.getByRole("button", { name: "What did I spend on dining out?" }));

  await screen.findByText("Opened both.");
  await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/transactions?range=month&category=dining&flow=spend"));
  expect(screen.getByText("Opened Activity: this month, one category, spending.")).toBeTruthy();
  expect(openLog).toHaveBeenCalledWith("450 swiggy yesterday");
  expect(sent).toHaveLength(3);
  expect(sent[1]?.messages.at(-1)?.parts.find((part) => part.type === "tool-filter_activity")).toMatchObject({
    state: "output-available", output: { done: "Opened Activity: this month, one category, spending." },
  });
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  await expectNoSeriousAxeViolations(document.body);
});

test("a reply shows bold as text weight and never as markup", async () => {
  renderPanel();
  replies.push([{ type: "start", messageId: "m1" }, { type: "start-step" }, ...text("**Ready to Assign:** ₹1,000 <img src=x onerror=alert(1)>"), { type: "finish-step" }, { type: "finish", finishReason: "stop" }]);
  fireEvent.click(screen.getByRole("button", { name: "Which card bill is due?" }));
  const strong = await screen.findByText("Ready to Assign:");
  expect(strong.tagName).toBe("STRONG");
  expect(strong.parentElement?.textContent).toBe("Ready to Assign: ₹1,000 <img src=x onerror=alert(1)>");
  expect(document.querySelector("img")).toBeNull();
});
