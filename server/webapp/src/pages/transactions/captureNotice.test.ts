import { beforeEach, expect, test } from "vitest";

import type { Capture } from "@/api/captures";
import { setActiveCurrencyMetadata } from "@/lib/money";
import { captureLine, captureSummary, needsAccount } from "./captureNotice";

const names: Record<string, string> = { groceries: "Groceries" };
const categoryName = (id: string) => names[id];

function capture(draft: Capture["draft"], parseError: string | null = null): Capture {
  return { id: "c", sender: "+910000000000", body: "Spent INR 3500 on groceries", receivedAt: 0, status: "unreadable", draft, parseError, transactionId: null, updatedAt: 0 };
}

const noAccount = capture({ amountCents: 3_500_00, isIncome: false, date: "2026-10-24", accountId: null, payee: null, categoryId: "groceries" }, "No matching account");
const unreadable = capture(null, "No amount found");

beforeEach(() => setActiveCurrencyMetadata("INR", 2));

test("a read message with no account says what it needs, with its amount and category", () => {
  expect(needsAccount(noAccount)).toBe(true);
  expect(captureLine(noAccount, categoryName)).toBe("₹3,500.00 · Groceries: which account paid?");
});

test("only a message with no draft, or no amount, says it could not be read", () => {
  expect(needsAccount(unreadable)).toBe(false);
  expect(captureLine(unreadable, categoryName)).toBe("1 bank message could not be read");
  const zero = capture({ amountCents: 0, isIncome: false, date: "2026-10-24", accountId: null, payee: null, categoryId: null });
  expect(captureLine(zero, categoryName)).toBe("1 bank message could not be read");
});

test("several messages name the shared gap, or say there are messages to add", () => {
  expect(captureSummary([noAccount, noAccount], false, categoryName)).toBe("2 bank messages need an account");
  expect(captureSummary([unreadable, unreadable], false, categoryName)).toBe("2 bank messages could not be read");
  expect(captureSummary([noAccount, unreadable], false, categoryName)).toBe("2 bank messages to add");
  expect(captureSummary([noAccount, noAccount], true, categoryName)).toBe("At least 2 bank messages need an account");
});
