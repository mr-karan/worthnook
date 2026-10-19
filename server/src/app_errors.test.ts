import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test, vi } from "vitest";

vi.mock("./llm/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./llm/client.ts")>()),
  chatJson: vi.fn(),
}));

import { createApp } from "./app.ts";
import type { AppConfig } from "./config.ts";
import * as schema from "./db/schema.ts";
import { isMachineCode, normalizeErrorBody } from "./errors.ts";
import { chatJson, LlmHttpError } from "./llm/client.ts";
import { memoryDatabase } from "./db/test_database.ts";

function makeApp(requireAuth = false) {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    ai: { enabled: true },
    defaultCurrency: "INR",
    requireAuth,
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return createApp({ db, config });
}

type Body = { error: unknown; code: unknown } & Record<string, unknown>;

async function expectErrorShape(response: Response, status: number): Promise<Body> {
  expect(response.status).toBe(status);
  expect(response.headers.get("content-type")).toContain("application/json");
  const body = (await response.json()) as Body;
  expect(typeof body.error, JSON.stringify(body)).toBe("string");
  expect(typeof body.code, JSON.stringify(body)).toBe("string");
  const message = body.error as string;
  const code = body.code as string;
  expect(isMachineCode(message), `error reads like a code: ${message}`).toBe(false);
  expect(message.trim().length).toBeGreaterThan(0);
  expect(isMachineCode(code), `code is not a machine token: ${code}`).toBe(true);
  return body;
}

const json = (method: string, body: unknown, headers: Record<string, string> = {}) => ({
  method,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

test("auth 401 from the API-key middleware", async () => {
  const app = makeApp(true);
  const body = await expectErrorShape(await app.request("/api/v1/accounts"), 401);
  expect(body.code).toBe("unauthorized");
});

test("notFound handler", async () => {
  const app = makeApp();
  const body = await expectErrorShape(await app.request("/api/v1/does-not-exist"), 404);
  expect(body.code).toBe("not_found");
});

test("zod validation failure names the failing fields", async () => {
  const app = makeApp();
  const body = await expectErrorShape(
    await app.request("/api/v1/accounts", json("POST", { name: 42 })),
    400,
  );
  expect(body.code).toBe("validation_failed");
  expect(body.error).toContain("name");
  expect(Array.isArray(body.issues)).toBe(true);
});

test("validation failure text is plain English per field, and issues keep the validator's words", async () => {
  const app = makeApp();
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ name: "x".repeat(201), kind: "savings" }, "name: use at most 200 characters"],
    [{ name: "", kind: "savings" }, "name: must not be empty"],
    [{ kind: "savings" }, "name: is required"],
    [{ name: "Bank", kind: "savings", openingBalanceCents: 1.5 }, "openingBalanceCents: must be a whole number"],
    [{ name: "Bank", kind: "savings", onBudget: "yes" }, "onBudget: must be true or false"],
    [{ name: "Bank", kind: "shoebox" }, "kind: must be one of savings, checking, credit_card, cash, wallet, loan, asset, liability"],
    [{ name: "Bank", kind: "savings", statementDay: 0 }, "statementDay: must be at least 1"],
    [{ name: "Bank", kind: "savings", colour: "red" }, "unknown field: colour"],
  ];
  for (const [payload, expected] of cases) {
    const body = await expectErrorShape(await app.request("/api/v1/accounts", json("POST", payload)), 400);
    expect(body.error, JSON.stringify(payload)).toBe(`Invalid request: ${expected}`);
  }
  const tooLong = await app.request("/api/v1/accounts", json("POST", { name: "x".repeat(201), kind: "savings" }));
  expect(((await tooLong.json()) as Body).issues).toEqual([
    { path: "name", message: "Too big: expected string to have <=200 characters" },
  ]);
});

test("AI: provider 402 surfaces the provider's message", async () => {
  const app = makeApp();
  vi.mocked(chatJson).mockRejectedValue(
    new LlmHttpError(402, "LLM 402: This request requires more credits."),
  );
  const quickEntry = await expectErrorShape(
    await app.request(
      "/api/v1/ai/quick-entry/parse",
      json("POST", { text: "coffee 120", today: "2026-09-06", minorDigits: 2 }),
    ),
    502,
  );
  expect(quickEntry.code).toBe("model_provider_error");
  expect(quickEntry.error).toContain("requires more credits");
  expect(quickEntry.providerStatus).toBe(402);

  const sms = await app.request(
    "/api/v1/sms/ingest",
    json("POST", { sender: "HDFCBK", body: "Rs.120 debited", receivedAt: 1 }),
  );
  expect(sms.status).toBe(202);
  expect((await sms.json() as { capture: { status: string } }).capture.status).toBe("pending");
});

test("AI disabled returns a sentence with a code", async () => {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const app = createApp({
    db,
    config: {
        ai: { enabled: false },
      rateLimit: { aiPerMinute: 0 },
    } as unknown as AppConfig,
  });
  const body = await expectErrorShape(
    await app.request("/api/v1/ai/quick-entry/parse", json("POST", {})),
    503,
  );
  expect(body.code).toBe("unavailable");
});

test("normalizeErrorBody accepts both error envelope shapes", () => {
  expect(normalizeErrorBody(422, { error: "unsupported_currency", message: "USD is not INR", currency: "USD" }))
    .toEqual({ error: "USD is not INR", code: "unsupported_currency", message: "USD is not INR", currency: "USD" });
  expect(normalizeErrorBody(400, { error: "Amount is required" })).toEqual({
    error: "Amount is required",
    code: "bad_request",
  });
  expect(normalizeErrorBody(400, { errors: [{ row: 1 }] })).toEqual({
    error: "The request was invalid.",
    code: "bad_request",
    errors: [{ row: 1 }],
  });
  expect(normalizeErrorBody(500, "<html>")).toEqual({
    error: "Internal server error.",
    code: "internal_error",
  });
});
