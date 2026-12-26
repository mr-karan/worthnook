import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../llm/client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm/client.ts")>()),
  chatJson: vi.fn(),
}));

import type { AppConfig } from "../config.ts";
import { chatJson } from "../llm/client.ts";
import { parseQuickEntry, type QuickEntryContext } from "./quick_entry_parser.ts";

const mockChat = vi.mocked(chatJson);
beforeEach(() => mockChat.mockReset().mockResolvedValue({ amount_minor: 100, payee: "From model", confidence: 0.9 }));

const parse = (text: string, overrides: Partial<QuickEntryContext> = {}) => parseQuickEntry({} as AppConfig, {
  text, today: "2026-09-05", minorDigits: 2, currencyCode: "INR",
  accounts: [{ id: "hdfc", name: "HDFC Savings", last4: "4821" }, { id: "axis", name: "Axis", last4: null }],
  categories: [{ id: "food", name: "Eating out", isIncome: false }, { id: "pay", name: "Salary", isIncome: true }],
  payees: [
    { name: "Swiggy", categoryId: "food" }, { name: "Store 24", categoryId: "food" }, { name: "Acme", categoryId: "pay" },
    { name: "Shop refund", categoryId: "food" }, { name: "Old", categoryId: "hidden" },
    { name: "Cafe", categoryId: "food" }, { name: "Cafe Axis", categoryId: "food" },
  ],
  ...overrides,
});

test.each([
  ["Swiggy HDFC Savings 340", { amountCents: 340_00, payeeName: "Swiggy", accountId: "hdfc" }],
  ["swiggy  hdfc savings 1,23,456.5", { amountCents: 1_23_456_50, payeeName: "Swiggy", accountId: "hdfc" }],
  ["Swiggy 99.05", { amountCents: 99_05, payeeName: "Swiggy", accountId: null }],
  ["Store 24 340", { amountCents: 340_00, payeeName: "Store 24", accountId: null }],
])("%s is read without the model", async (text, expected) => {
  expect(await parse(text)).toMatchObject({
    ...expected, isIncome: false, categoryId: "food", categorySource: "payee_memory", notes: null, date: "2026-09-05", amountGrounding: "grounded",
  });
  expect(mockChat).not.toHaveBeenCalled();
});

test.each([
  ["an extra word", "Swiggy dinner 340"],
  ["an unknown payee", "Zomato 340"],
  ["part of an account name", "Swiggy HDFC 340"],
  ["a shorthand amount", "Swiggy 1.5k"],
  ["a currency sign", "Swiggy $45"],
  ["a decimal comma", "Swiggy 1,23"],
  ["too many decimals", "Swiggy 1.234"],
  ["no amount", "Swiggy"],
  ["zero", "Swiggy 0"],
  ["a day", "Swiggy yesterday 340"],
  ["a payee remembered as income", "Acme 50000"],
  ["a refund", "Shop refund 340"],
  ["a payee whose category is gone or hidden", "Old 340"],
  ["two readings", "Cafe Axis 340"],
])("%s still goes to the model", async (_why, text) => {
  expect((await parse(text)).payeeName).toBe("From model");
});

test("a currency without minor units takes whole amounts only", async () => {
  expect(await parse("Swiggy 340", { minorDigits: 0 })).toMatchObject({ amountCents: 340, payeeName: "Swiggy" });
  expect((await parse("Swiggy 340.5", { minorDigits: 0 })).payeeName).toBe("From model");
});
