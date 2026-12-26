/** @vitest-environment jsdom */
import { afterEach, expect, test, vi } from "vitest";

import { mockServer } from "@/test/harness";
import { ApiError, UNAUTHORIZED_EVENT, api, formErrors } from "./api";

afterEach(() => vi.unstubAllGlobals());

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

test("a write whose reply is lost says it may have been saved", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
  await expect(api.post("/api/v1/transactions")).rejects.toThrow("Could not confirm the change.");
  await expect(api.get("/api/v1/bootstrap")).rejects.toThrow("Could not reach the server.");
});

test("a problem with a field the form does not show still reaches the person", () => {
  const refused = (...paths: string[]) => new ApiError("", 400, { code: "validation_failed", issues: paths.map(path => ({ path, message: "must be at most 5" })) });
  const show = (error: unknown) => formErrors(error, { amountCents: "amount" }, "Try again.");
  expect(show(refused("amountCents"))).toEqual({ fields: { amount: "Must be at most 5." }, form: null });
  expect(show(refused("amountCents", "occurredAt")).form).toBe("Some values are not valid. Check them and try again.");
  expect(show(new Error("Reply lost."))).toEqual({ fields: {}, form: "Reply lost." });
});
