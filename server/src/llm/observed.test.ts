import { afterEach, expect, test, vi } from "vitest";

import { log } from "../log.ts";
import { LlmHttpError } from "./client.ts";
import { observedCall } from "./observed.ts";

afterEach(() => vi.restoreAllMocks());

const SECRET_BODY = "the user's prompt, echoed back";

function call(send: (signal: AbortSignal) => Promise<Response>, read = async (response: Response) => response.text()) {
  return observedCall({
    event: "ai_call", name: "LLM request", timeoutMs: 20, fields: { route: "test", model: "fixture" }, send,
    httpError: async (response) => new LlmHttpError(response.status, `LLM ${response.status}: ${await response.text()}`),
    read,
  });
}

function lines() {
  const written: Record<string, unknown>[] = [];
  const record = (event: string, fields?: Record<string, unknown>) => { written.push({ event, ...fields }); };
  vi.spyOn(log, "info").mockImplementation(record);
  vi.spyOn(log, "warn").mockImplementation(record);
  return written;
}

test("one line per outcome, with the status and never a body", async () => {
  const logged = lines();
  expect(await call(async () => new Response("answer"))).toBe("answer");
  await expect(call(async () => new Response(SECRET_BODY, { status: 402 }))).rejects.toBeInstanceOf(LlmHttpError);
  await expect(call(async () => { throw new TypeError("connection refused"); })).rejects.toThrow("connection refused");
  await expect(call((signal) => new Promise((_, fail) => signal.addEventListener("abort", () => fail(signal.reason)))))
    .rejects.toThrow("LLM request timed out after 20ms");
  await expect(call(async () => new Response(SECRET_BODY), async (_response) => { throw new Error("bad shape"); }))
    .rejects.toThrow("bad shape");

  expect(logged.map((line) => [line.outcome, line.status])).toEqual([
    ["ok", 200], ["http_error", 402], ["transport_error", undefined], ["timeout", undefined], ["output_error", 200],
  ]);
  expect(logged.every((line) => line.event === "ai_call" && line.route === "test" && typeof line.latencyMs === "number")).toBe(true);
  expect(JSON.stringify(logged)).not.toContain(SECRET_BODY);
});

test("counts noted before a bad answer still reach the line", async () => {
  const logged = lines();
  await expect(observedCall({
    event: "ai_decision", name: "Decisions request", timeoutMs: 1_000, fields: { route: "test" },
    send: async () => new Response("{}"),
    httpError: async (response) => new LlmHttpError(response.status, "refused"),
    read: async (_response, note) => { note({ promptTokens: 12 }); throw new Error("bad shape"); },
  })).rejects.toThrow();
  expect(logged).toMatchObject([{ event: "ai_decision", outcome: "output_error", promptTokens: 12 }]);
});
