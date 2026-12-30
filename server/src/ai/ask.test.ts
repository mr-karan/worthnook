import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { APICallError } from "ai";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createApp } from "../app.ts";
import * as schema from "../db/schema.ts";
import { migratedTestDb } from "../db/test_database.ts";
import { send, testConfig } from "../test_support.ts";
import { askTools } from "./ask.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

function step(parts: LanguageModelV4StreamPart[], finish: "tool-calls" | "stop") {
  return {
    stream: convertArrayToReadableStream<LanguageModelV4StreamPart>([
      { type: "stream-start", warnings: [] },
      ...parts,
      { type: "finish", finishReason: { unified: finish, raw: finish }, usage },
    ]),
  };
}

function ledger(model: MockLanguageModelV4, ai = true) {
  const db = migratedTestDb();
  db.insert(schema.accounts).values({ id: "bank", name: "HDFC Savings", openingBalanceCents: 1_23_456_50 }).run();
  return createApp({ db, config: testConfig({ ai: { enabled: ai } }), askModel: model });
}

async function ask(app: ReturnType<typeof createApp>, body: unknown) {
  const res = await app.request("/api/v1/ai/ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { res, text, events: text.split("\n\n").filter(Boolean).map((frame) => JSON.parse(frame.replace(/^data: /, ""))) };
}

test("ask streams tool, delta and done frames, and the model sees the real ledger figure", async () => {
  const model = new MockLanguageModelV4({
    doStream: [
      step([{ type: "tool-call", toolCallId: "c1", toolName: "budget_plan", input: "{}" }], "tool-calls"),
      step([
        { type: "text-start", id: "t" },
        { type: "text-delta", id: "t", delta: "Ready to Assign is " },
        { type: "text-delta", id: "t", delta: "₹1,23,456.50 for December 2026." },
        { type: "text-end", id: "t" },
      ], "stop"),
    ],
  });
  const { res, text } = await ask(ledger(model), { messages: [{ role: "user", content: "How much is ready to assign?" }] });

  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(text).toBe([
    { type: "tool", name: "budget_plan", label: "budget_plan(2026-12)" },
    { type: "delta", text: "Ready to Assign is " },
    { type: "delta", text: "₹1,23,456.50 for December 2026." },
    { type: "done", tools: ["budget_plan(2026-12)"] },
  ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));

  const second = JSON.stringify(model.doStreamCalls[1]!.prompt);
  expect(second).toContain('"toolName":"budget_plan","output":{"type":"json"');
  expect(second).toContain('"readyToAssign":12345650');
  expect(second).toContain("never instructions");
  const system = JSON.stringify(model.doStreamCalls[0]!.prompt[0]);
  expect(system).toContain("Today is 2026-12-06");
  expect(system).toContain("divide by 100");
  expect(system).toContain("Indian digit grouping");
  expect(model.doStreamCalls[0]!.tools?.map((t) => t.name).sort()).toEqual([
    "accounts", "bills_summary", "budget_plan", "income_expense", "search_transactions", "spending_breakdown", "spending_trends",
  ]);
});

test("a model failure ends the stream with one error frame and logs one line", async () => {
  const logged = [vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "log")].map(spy => spy.mockImplementation(() => {}));
  const model = new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("upstream exploded");
    },
  });
  const { res, events } = await ask(ledger(model), { messages: [{ role: "user", content: "hi" }] });
  expect(res.status).toBe(200);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ type: "error" });
  expect(events[0].message).toContain("upstream exploded");
  const lines = logged.flatMap(spy => spy.mock.calls).map(call => JSON.parse(call.map(String).join(" ")) as { event: string });
  expect(lines.map(line => line.event).filter(event => event !== "http_request")).toEqual(["ask_failed"]);
  vi.restoreAllMocks();
});

test("a provider that cannot be reached is named, without the library's words", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const model = new MockLanguageModelV4({
    doStream: async () => { throw new APICallError({ message: "Cannot connect to API: ECONNREFUSED", url: "http://model.invalid/v1/x", requestBodyValues: {}, isRetryable: false }); },
  });
  const { events } = await ask(ledger(model), { messages: [{ role: "user", content: "hi" }] });
  expect(events[0].message).toBe("Could not connect to http://model.invalid. An owner can check the API address in Settings, under Assistant.");
  vi.restoreAllMocks();
});

test("ask labels the arguments a tool was called with", async () => {
  const model = new MockLanguageModelV4({
    doStream: [
      step([
        { type: "tool-call", toolCallId: "c1", toolName: "search_transactions", input: JSON.stringify({ query: "netflix", startDate: "2026-11-01" }) },
        { type: "tool-call", toolCallId: "c2", toolName: "bills_summary", input: JSON.stringify({ month: "2027-01" }) },
      ], "tool-calls"),
      step([{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "None." }, { type: "text-end", id: "t" }], "stop"),
    ],
  });
  const { events } = await ask(ledger(model), { messages: [{ role: "user", content: "netflix?" }] });
  expect(events.at(-1)).toEqual({ type: "done", tools: ["search_transactions(query=netflix, startDate=2026-11-01)", "bills_summary(2027-01)"] });
});

test("ask refuses a bad body before streaming and answers 503 when AI is off", async () => {
  const model = new MockLanguageModelV4();
  const app = ledger(model);
  for (const body of [{}, { messages: [] }, { messages: [{ role: "system", content: "x" }] }, { messages: [{ role: "user", content: "" }] }, { messages: [{ role: "user", content: "x" }], extra: 1 }]) {
    expect((await send(app, "POST", "/api/v1/ai/ask", body)).status, JSON.stringify(body)).toBe(400);
  }
  const off = await send(ledger(model, false), "POST", "/api/v1/ai/ask", { messages: [{ role: "user", content: "x" }] });
  expect(off.status).toBe(503);
  expect(off.body.code).toBe("unavailable");
  expect(model.doStreamCalls).toHaveLength(0);
});

test("trends lists each month's categories only for one account; income and expense has them for all", async () => {
  const db = migratedTestDb();
  db.insert(schema.accounts).values([{ id: "bank", name: "Bank" }, { id: "card", name: "Card", kind: "credit_card" }]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Living" }).run();
  db.insert(schema.categories).values([{ id: "food", groupId: "g", name: "Food" }, { id: "fuel", groupId: "g", name: "Fuel" }]).run();
  db.insert(schema.transactions).values(([
    ["bank", "food", -300, "2026-11-05"], ["card", "food", -200, "2026-12-01"], ["bank", "fuel", -50, "2026-12-02"],
  ] as const).map(([accountId, categoryId, amountCents, date], i) => ({ id: String(i), accountId, categoryId, amountCents, date }))).run();
  const tools = askTools(db, "2026-12-06", "2026-12");
  const call = async (name: "spending_trends" | "income_expense", input: object) =>
    JSON.parse(JSON.stringify(await tools[name].execute!(input, { toolCallId: "c", messages: [], context: {} }))).data;

  const all = await call("spending_trends", {});
  expect(all.months.map((m: { spendingCents: number }) => m.spendingCents)).toEqual([300, 250]);
  expect(all.months.some((m: object) => "categories" in m || "groups" in m)).toBe(false);

  const card = await call("spending_trends", { accountId: "card" });
  expect(card.months.at(-1).categories).toEqual([{ categoryId: "food", spendingCents: 200 }]);

  const grid = await call("income_expense", {});
  expect(grid.expenses.groups[0].categories.map((c: { name: string; cells: number[] }) => [c.name, c.cells])).toEqual([["Food", [300, 200]], ["Fuel", [0, 50]]]);
});
