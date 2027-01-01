import { afterEach, expect, test, vi } from "vitest";

// Only the network boundary is mocked, so context loading, memory and currency rejection run for real.
vi.mock("../llm/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm/client.ts")>()),
  chatJson: vi.fn(),
}));

import { canonicalCreditCardPaymentsGroupId } from "../canonical_ids.ts";
import * as schema from "../db/schema.ts";
import { chatJson } from "../llm/client.ts";
import { send, testApp } from "../test_support.ts";

const mockChat = vi.mocked(chatJson);
afterEach(() => vi.clearAllMocks());

function makeApp() {
  const { app, db } = testApp({ ai: { enabled: true } });
  db.insert(schema.accounts).values([
    { id: "hdfc", name: "HDFC Savings", kind: "savings", last4: "4821" },
    { id: "millennia", name: "HDFC Millennia", kind: "credit_card", last4: "7730" },
    { id: "old", name: "Old wallet", kind: "cash", archived: true },
  ]).run();
  db.insert(schema.categoryGroups).values({ id: "g", name: "Everyday" }).run();
  db.insert(schema.categories).values([
    { id: "food", groupId: "g", name: "Eating out" },
    { id: "groc", groupId: "g", name: "Groceries" },
    { id: "secret", groupId: "g", name: "Hidden stuff", hidden: true },
  ]).run();
  return { app, db };
}

test("the server supplies the ledger context, so a client sends only the note", async () => {
  const { app, db } = makeApp();
  db.insert(schema.categoryGroups).values({ id: canonicalCreditCardPaymentsGroupId(), name: "Credit card payments" }).run();
  db.insert(schema.categories).values({ id: "envelope", groupId: canonicalCreditCardPaymentsGroupId(), name: "Millennia envelope" }).run();
  mockChat.mockResolvedValue({ amount_minor: 34000, is_income: false, payee: "Swiggy", account_hint: "7730", confidence: 0.9 });
  const res = await send(app, "POST", "/api/v1/ai/parse", { text: "swiggy 340 on 7730" });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({
    amountCents: 34000, payeeName: "Swiggy", payeeSource: "model", accountId: "millennia",
    categoryId: "food", categorySource: "dictionary", amountGrounding: "grounded",
  });
  const prompt = mockChat.mock.calls[0]![1].user;
  expect(prompt).toContain('"HDFC Millennia"');
  expect(prompt).not.toContain("Old wallet");
  expect(prompt).not.toContain("Hidden stuff");
  expect(prompt).not.toContain("Millennia envelope");
  expect(prompt).toContain("currency: INR");
});

test("Quick Log asks WORTHNOOK_PARSE_MODEL's model", async () => {
  const { app } = testApp({ ai: { enabled: true }, modelId: "base", parseModelId: "fast" });
  mockChat.mockResolvedValue({ amount_minor: 34000, is_income: false, payee: "Swiggy", confidence: 0.9 });
  await send(app, "POST", "/api/v1/ai/parse", { text: "swiggy 340" });
  expect(mockChat.mock.calls[0]![0].modelId).toBe("fast");
});

test("a category saved on a row becomes the next draft's category, ahead of the dictionary and the model", async () => {
  const { app } = makeApp();
  const booked = await send(app, "POST", "/api/v1/transactions", {
    accountId: "hdfc", amountCents: -34000, date: "2026-09-01", payeeName: "Swiggy Instamart", categoryId: "groc",
  });
  expect(booked.status).toBe(201);
  mockChat.mockResolvedValue({ amount_minor: 52000, payee: "swiggy instamart", category_hint: "Eating out", confidence: 0.9 });
  const res = await send(app, "POST", "/api/v1/ai/parse", { text: "520 swiggy instamart party snacks" });
  expect(res.body).toMatchObject({
    payeeName: "Swiggy Instamart", payeeSource: "payee_memory", categoryId: "groc", categorySource: "payee_memory",
  });
  expect(mockChat.mock.calls[0]![1].user).toContain('"Swiggy Instamart"→"Groceries"');
});

test("a suggestion plus an amount is read from the ledger, unless the payee pays you", async () => {
  const { app, db } = makeApp();
  db.insert(schema.categoryGroups).values({ id: "in", name: "Income", isIncome: true }).run();
  db.insert(schema.categories).values({ id: "salary", groupId: "in", name: "Salary" }).run();
  for (const [payeeName, amountCents, categoryId] of [["Swiggy", -34000, "food"], ["Swiggy", -20000, "food"], ["Acme", 5000000, "salary"]] as const) {
    expect((await send(app, "POST", "/api/v1/transactions", { accountId: "hdfc", amountCents, date: "2026-09-01", payeeName, categoryId })).status).toBe(201);
  }
  const { suggestions } = (await send(app, "GET", "/api/v1/payees/suggestions")).body;
  const res = await send(app, "POST", "/api/v1/ai/parse", { text: `${suggestions[0].text} 520` });
  expect(res.body).toMatchObject({ amountCents: 52000, payeeName: "Swiggy", categoryId: "food", isIncome: false });
  expect(mockChat).not.toHaveBeenCalled();
  expect((await send(app, "GET", "/api/v1/transactions/search?startDate=2026-01-01&endDate=2027-12-31&limit=50")).body.transactions).toHaveLength(3);
  // Someone booked without a category: the ledger knows the name, and memory does not.
  await send(app, "POST", "/api/v1/transactions", { accountId: "hdfc", amountCents: -100, date: "2026-09-01", payeeName: "Swiggy HDFC Savings" });
  mockChat.mockResolvedValue({ amount_minor: 52000, payee: "Swiggy HDFC Savings", confidence: 0.9 });
  expect((await send(app, "POST", "/api/v1/ai/parse", { text: "Swiggy HDFC Savings 520" })).body.payeeName).toBe("Swiggy HDFC Savings");
  mockChat.mockResolvedValue({ amount_minor: 5000000, is_income: true, payee: "Acme", confidence: 0.9 });
  expect((await send(app, "POST", "/api/v1/ai/parse", { text: "Acme 50000" })).body.isIncome).toBe(true);
});

test("a foreign amount is a 422, never a draft", async () => {
  const { app } = makeApp();
  mockChat.mockResolvedValue({ amount_minor: 4500, is_income: false, payee: null, currency: "USD", confidence: 0.9 });
  const res = await send(app, "POST", "/api/v1/ai/parse", { text: "$45 lunch" });
  expect(res.status).toBe(422);
  expect(res.body).toMatchObject({ code: "unsupported_currency", currency: "USD" });
});

test("the body is strict: only text and an optional today", async () => {
  const { app } = makeApp();
  expect((await send(app, "POST", "/api/v1/ai/parse", { text: "coffee 80", accounts: [] })).status).toBe(400);
  expect((await send(app, "POST", "/api/v1/ai/parse", { text: "  " })).status).toBe(400);
  mockChat.mockResolvedValue({ amount_minor: 8000, payee: "Cafe", confidence: 0.9 });
  const dated = await send(app, "POST", "/api/v1/ai/parse", { text: "coffee 80", today: "2026-03-04" });
  expect(dated.body.date).toBe("2026-03-04");
  expect(mockChat).toHaveBeenCalledTimes(1);
});
