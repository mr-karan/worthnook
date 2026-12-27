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
  accounts: [{ id: "hdfc", name: "HDFC Savings", last4: "4821" }, { id: "axis", name: "Axis", last4: null }, { id: "axis-2", name: "Axis 2", last4: null }],
  categories: [{ id: "food", name: "Eating out", isIncome: false }, { id: "pay", name: "Salary", isIncome: true }],
  payees: [
    { name: "Swiggy", categoryId: "food" }, { name: "Store", categoryId: "food" }, { name: "Store 24", categoryId: "food" }, { name: "Acme", categoryId: "pay" },
    { name: "Shop refund", categoryId: "food" }, { name: "Old", categoryId: "hidden" }, { name: "May", categoryId: "food" },
    { name: "Cafe", categoryId: "food" }, { name: "Cafe Axis", categoryId: "food" }, { name: "Tea", categoryId: "food" },
  ],
  payeeKeys: new Set(["swiggy", "tea axis", "tea 40"]),
  ...overrides,
});

test.each([
  ["Swiggy HDFC Savings 340", { amountCents: 340_00, payeeName: "Swiggy", accountId: "hdfc" }],
  ["swiggy  hdfc savings 1,23,456.5", { amountCents: 1_23_456_50, payeeName: "Swiggy", accountId: "hdfc" }],
  ["Swiggy 99.05", { amountCents: 99_05, payeeName: "Swiggy", accountId: null }],
  ["Swiggy 1,200", { amountCents: 1_200_00, payeeName: "Swiggy", accountId: null }],
  ["Swiggy 1,234,567", { amountCents: 12_34_567_00, payeeName: "Swiggy", accountId: null }],
  ["Swiggy 1200", { amountCents: 1_200_00, payeeName: "Swiggy", accountId: null }],
  ["Swiggy 0.50", { amountCents: 50, payeeName: "Swiggy", accountId: null }],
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
  ["1.200, which may be 1,200", "Swiggy 1.200"],
  ["12k", "Swiggy 12k"],
  ["12 k", "Swiggy 12 k"],
  ["1.5k", "Swiggy 1.5k"],
  ["a currency sign", "Swiggy $45"],
  ["a minus sign", "Swiggy -340"],
  ["a decimal comma", "Swiggy 1,23"],
  ["a decimal comma after a zero", "Swiggy 0,500"],
  ["a leading zero", "Swiggy 0340"],
  ["both separators the other way round", "Swiggy 1.200,50"],
  ["commas in no known place", "Swiggy 1,234,56"],
  ["too many decimals", "Swiggy 1.2345"],
  ["no amount", "Swiggy"],
  ["zero", "Swiggy 0"],
  ["two numbers", "Swiggy 2 340"],
  ["a space between thousands", "Swiggy 1 200"],
  ["a sum", "Swiggy 200+140"],
  ["a number in the payee and another after it", "Store 24 340"],
  ["a number in the account and another after it", "Swiggy Axis 2 340"],
  ["a payee whose name ends in the number", "Store 24"],
  ["a payee that is not remembered, whose name ends in the number", "Tea 40"],
  ["an account whose name ends in the number", "Swiggy Axis 2"],
  ["the last digits of an account", "Swiggy HDFC Savings 4821"],
  ["a word for a day", "Swiggy yesterday 340"],
  ["a day before the amount", "Swiggy 5 Dec 340"],
  ["a day after the amount", "Swiggy 340 5/12"],
  ["a day in numbers", "Swiggy 5/12"],
  ["a day with a dot", "Swiggy 5.12"],
  ["a whole date", "Swiggy 2026-12-05"],
  ["a whole date without dashes", "Swiggy 20261205"],
  ["a month that is also a payee", "May 5"],
  ["a payee remembered as income", "Acme 50000"],
  ["a refund", "Shop refund 340"],
  ["a payee whose category is gone or hidden", "Old 340"],
  ["two readings", "Cafe Axis 340"],
  ["a payee that is not remembered but could be meant", "Tea Axis 340"],
])("%s still goes to the model", async (_why, text) => {
  expect((await parse(text)).payeeName).toBe("From model");
  expect(mockChat).toHaveBeenCalledOnce();
});

test("a currency without minor units takes whole amounts only, and one with three takes nothing that may be a thousand", async () => {
  expect(await parse("Swiggy 340", { minorDigits: 0 })).toMatchObject({ amountCents: 340, payeeName: "Swiggy" });
  expect((await parse("Swiggy 340.5", { minorDigits: 0 })).payeeName).toBe("From model");
  expect(await parse("Swiggy 340.5", { minorDigits: 3 })).toMatchObject({ amountCents: 340_500, payeeName: "Swiggy" });
  for (const text of ["Swiggy 1,200", "Swiggy 1.200"]) expect((await parse(text, { minorDigits: 3 })).payeeName).toBe("From model");
});
