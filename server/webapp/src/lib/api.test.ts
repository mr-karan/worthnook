/** @vitest-environment jsdom */
import { MutationObserver } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";

import { mockServer } from "@/test/harness";
import { ApiError, UNAUTHORIZED_EVENT, api, formErrors } from "./api";
import { queryClient } from "./query";
import { isReachable, setReachable } from "./reach";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("a refused session ends it everywhere, but a wrong password stays a form error", async () => {
  const denied = () => Response.json({ error: "Wrong password." }, { status: 401 });
  mockServer({ "GET /api/v1/bootstrap": denied, "POST /api/v1/auth/login": denied });
  const ended = vi.fn();
  window.addEventListener(UNAUTHORIZED_EVENT, ended);
  await expect(api.post("/api/v1/auth/login")).rejects.toThrow("Wrong password.");
  expect(ended).not.toHaveBeenCalled();
  await expect(api.get("/api/v1/bootstrap")).rejects.toThrow("Your session ended.");
  expect(ended).toHaveBeenCalledOnce();
  window.removeEventListener(UNAUTHORIZED_EVENT, ended);
});

test("a write whose reply is lost says it may have been saved, and is not sent again", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
  await expect(api.post("/api/v1/transactions")).rejects.toThrow("Can’t reach the server, so this may not have been saved.");
  await expect(api.get("/api/v1/bootstrap")).rejects.toThrow("Could not reach the server.");
  const send = vi.fn(() => api.post("/api/v1/transactions"));
  await expect(new MutationObserver(queryClient, { mutationFn: send }).mutate()).rejects.toThrow("Can’t reach the server, so this may not have been saved.");
  expect(send).toHaveBeenCalledOnce();
});

test("a read gives up after 20 seconds, and an expense in the time it has, whether the server is silent or stops halfway", async () => {
  vi.useFakeTimers();
  // iPhones before iOS 17.4 have no AbortSignal.any.
  vi.stubGlobal("AbortSignal", { ...AbortSignal, any: undefined, timeout: undefined });
  const aborted = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error)));
  const silent = (_: string, init: RequestInit) => aborted(init.signal!);
  const halfway = (status: number) => async (_: string, init: RequestInit) => new Response(new ReadableStream({
    start(body) {
      body.enqueue(new TextEncoder().encode('{"error":'));
      aborted(init.signal!).catch((reason: unknown) => body.error(reason));
    },
  }), { status });
  for (const server of [silent, halfway(200), halfway(500)]) {
    mockServer({ "GET /api/v1/bootstrap": () => ({}) });
    await api.get("/api/v1/bootstrap");
    expect(isReachable()).toBe(true);
    vi.stubGlobal("fetch", server);
    const failed = vi.fn();
    void api.get("/api/v1/bootstrap").catch(failed);
    await vi.advanceTimersByTimeAsync(19_000);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(failed).toHaveBeenCalledWith(new ApiError("Could not reach the server. Try again.", 0));
    expect(isReachable()).toBe(false);
  }
  const failed = vi.fn();
  void api.post("/api/v1/transactions", {}, 6_000).catch(failed);
  await vi.advanceTimersByTimeAsync(6_000);
  expect(failed).toHaveBeenCalledWith(new ApiError("Can’t reach the server, so this may not have been saved. When it is back, check before you try again.", 0));
});

test("leaving a page stops its read, and does not mean the server is gone", async () => {
  vi.stubGlobal("fetch", (_: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason as Error))));
  setReachable(true);
  const page = new AbortController();
  const read = api.get("/api/v1/bootstrap", page.signal);
  page.abort();
  await expect(read).rejects.toMatchObject({ name: "AbortError" });
  expect(isReachable()).toBe(true);
});

test("a problem with a field the form does not show still reaches the person", () => {
  const refused = (...paths: string[]) => new ApiError("", 400, { code: "validation_failed", issues: paths.map(path => ({ path, message: "must be at most 5" })) });
  const show = (error: unknown) => formErrors(error, { amountCents: "amount" }, "Try again.");
  expect(show(refused("amountCents"))).toEqual({ fields: { amount: "Must be at most 5." }, form: null });
  expect(show(refused("amountCents", "occurredAt")).form).toBe("Some values are not valid. Check them and try again.");
  expect(show(new Error("Reply lost."))).toEqual({ fields: {}, form: "Reply lost." });
});

test.each([
  [{ code: "validation_failed", error: "Invalid request: access: Choose at least one area.", issues: [{ path: "access", message: "Choose at least one area." }] }, "Choose at least one area."],
  [{ code: "projection_invalid", error: "transactions/92be4e7c.categoryId references missing entity e9c9d87a" }, "That category was deleted. Choose another."],
  [{ code: "projection_invalid", error: "recurrences/r1.nextDueDate is not a real YYYY-MM-DD date" }, "This change does not fit the rest of your ledger, so it was not saved. Check the dates and amounts."],
  [{ code: "invalid_search", error: "startDate must be on or before endDate" }, "Choose an end date on or after the start date."],
])("a refusal reaches a person without request keys or row IDs", async (body, text) => {
  vi.stubGlobal("fetch", async () => Response.json(body, { status: 400 }));
  await expect(api.post("/api/v1/transactions")).rejects.toMatchObject({ message: text, status: 400 });
});
