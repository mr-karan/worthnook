import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { afterEach, expect, test, vi } from "vitest";

// Only the LLM-backed parser is mocked; the rest is real, so the rules-on-draft path runs against a real DB.
vi.mock("../ai/sms_parser.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ai/sms_parser.ts")>()),
  parseSms: vi.fn(),
}));
// Mock only the network boundary (chatJson): the real parser's currency rejection (assertHomeCurrency) runs through the route.
vi.mock("../llm/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm/client.ts")>()),
  chatJson: vi.fn(),
}));

import { createApp } from "../app.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import type { SmsParseResult } from "../ai/sms_parser.ts";
import { parseSms } from "../ai/sms_parser.ts";
import { chatJson } from "../llm/client.ts";
import { memoryDatabase } from "../db/test_database.ts";

const mockParseSms = vi.mocked(parseSms);
const mockChat = vi.mocked(chatJson);

const at = 1_700_000_000_000;

function makeApp() {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  const config = {
    ai: { enabled: true },
    defaultCurrency: "INR",
    rateLimit: { aiPerMinute: 0 },
  } as unknown as AppConfig;
  return { app: createApp({ db, config }), db };
}

function addRule(
  db: Db,
  o: {
    conditions: Array<{ field: string; op: string; value?: unknown }>;
    actions: Array<{ type: string; value?: unknown }>;
  },
) {
  db.insert(schema.rules)
    .values({
      id: `rule-${Math.random().toString(36).slice(2)}`,
      name: "r",
      enabled: true,
      stage: "main",
      priority: 100,
      triggerType: "user",
      triggerPayload: JSON.stringify({ match: "all", conditions: o.conditions }),
      actionPayload: JSON.stringify({ actions: o.actions }),
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

afterEach(() => vi.clearAllMocks());

test("#74: /api/v1/sms/ingest applies rules to the candidate, and books nothing without an account", async () => {
  const { app, db } = makeApp();
  db.insert(schema.categoryGroups)
    .values({ id: "g1", name: "Everyday", sortOrder: 0 })
    .run();
  db.insert(schema.categories)
    .values({ id: "cat-groc", name: "Groceries", groupId: "g1" })
    .run();
  addRule(db, {
    conditions: [{ field: "payee", op: "contains", value: "blink" }],
    actions: [
      { type: "set_payee", value: "Blinkit Store" },
      { type: "set_category", value: "cat-groc" },
    ],
  });

  const parsed: SmsParseResult = {
    status: "transaction",
    candidate: {
      amountCents: 500_00,
      isIncome: false,
      currency: "INR",
      payee: "Blinkit",
      accountHint: null,
      categoryHint: null,
      categoryId: null,
      date: "2026-07-01",
      bankRef: null,
      confidence: 0.9,
      confidenceLevel: "high",
      parserVersion: 1,
    cardPayment: null,
    kind: null,
    grounding: { amount: "grounded", direction: "grounded", bankRef: "ungrounded", date: "grounded" },
    selfTransfer: false,
    },
  };
  mockParseSms.mockResolvedValue(parsed);

  const res = await app.request("/api/v1/sms/ingest", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sender: "JM-HDFCB",
      body: "INR 500.00 spent at Blinkit",
      receivedAt: at,
    }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { capture: { status: string; parseError: string | null; draft: { payee: string | null; categoryId: string | null } } };
  expect(body.capture).toMatchObject({ status: "unreadable", parseError: "No matching account" });
  expect(body.capture.draft.payee).toBe("Blinkit Store");
  expect(body.capture.draft.categoryId).toBe("cat-groc");

  // No account names where the money moved, so the message waits for a person.
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});

test("Quick Entry draft shows a stored account rule ahead of a model category", async () => {
  const { app, db } = makeApp();
  db.insert(schema.accounts).values({ id: "a1", name: "Cash", kind: "checking" }).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Daily" }).run();
  db.insert(schema.categories).values([
    { id: "food", name: "Food", groupId: "g" },
    { id: "shopping", name: "Shopping", groupId: "g" },
  ]).run();
  addRule(db, {
    conditions: [{ field: "payee", op: "contains", value: "Acme" }, { field: "account", op: "is", value: "a1" }],
    actions: [{ type: "set_category", value: "food" }],
  });
  mockChat.mockResolvedValue({ amount_minor: 25000, is_income: false, payee: "Acme", account_hint: "Cash",
    category_hint: "Shopping", confidence: 0.9 });
  const res = await app.request("/api/v1/ai/quick-entry/parse", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "Acme 250 Cash", today: "2026-09-15", minorDigits: 2,
      accounts: [{ id: "a1", name: "Cash" }],
      categories: [{ id: "food", name: "Food" }, { id: "shopping", name: "Shopping" }] }),
  });
  expect(res.status).toBe(200);
  expect((await res.json() as { categoryId: string | null }).categoryId).toBe("food");
});

test("/api/v1/ai/quick-entry/parse rejects a foreign-currency amount with 422, not a normal 200", async () => {
  const { app } = makeApp();
  mockChat.mockResolvedValue({
    amount_minor: 4500,
    is_income: false,
    payee: null,
    currency: "USD",
    confidence: 0.9,
  });

  const res = await app.request("/api/v1/ai/quick-entry/parse", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: "$45 lunch in nyc",
      today: "2026-07-01",
      minorDigits: 2,
    }),
  });
  expect(res.status).toBe(422);
  const body = (await res.json()) as { code: string; currency: string };
  expect(body.code).toBe("unsupported_currency");
  expect(body.currency).toBe("USD");
});

test("/api/v1/sms/ingest forwards an optional parseHint to the parser, still draft-only", async () => {
  const { app, db } = makeApp();
  mockParseSms.mockResolvedValue({ status: "parse_failed", candidate: null, error: "x" });

  const res = await app.request("/api/v1/sms/ingest", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      sender: "JM-HDFCB",
      body: "INR 15000.00 debited to someone@upi",
      receivedAt: at,
      parseHint: "rent to landlord",
    }),
  });
  expect(res.status).toBe(200);
  expect(mockParseSms).toHaveBeenCalledTimes(1);
  expect(mockParseSms.mock.calls[0]![1].userHint).toBe("rent to landlord");
  expect(db.select().from(schema.transactions).all()).toHaveLength(0);
});
