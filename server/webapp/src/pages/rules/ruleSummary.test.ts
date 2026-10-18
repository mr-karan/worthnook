import { afterEach, expect, test } from "vitest";
import { resetActiveCurrencyMetadata, setActiveCurrencyMetadata } from "@/lib/money";
import type { Rule } from "@/lib/rulesTypes";
import { ruleSummary } from "./ruleSummary";

const rule: Rule = {
  id: "r1", name: "Food", enabled: true, stage: "main", priority: 100,
  triggerType: "user", createdAt: 0, updatedAt: 0, valid: true, validationErrors: [],
  triggerPayload: { match: "all", conditions: [{ field: "account", op: "oneOf", value: ["a1", "a2"] }, { field: "amount", op: "between", value: [-50000, -10000] }] },
  actionPayload: { actions: [{ type: "set_category", value: "c1" }] },
};
const names = { accounts: [{ id: "a1", name: "Checking" }, { id: "a2", name: "Cash" }], categories: [{ id: "c1", name: "Groceries" }] };
afterEach(resetActiveCurrencyMetadata);

test("summaries show saved names, currency, range and all/any joins", () => {
  setActiveCurrencyMetadata("INR", 2);
  expect(ruleSummary(rule, names)).toBe("Account is one of Checking, Cash; and Amount is between -₹500.00 and -₹100.00 → set category to Groceries");
  expect(ruleSummary({ ...rule, triggerPayload: { ...rule.triggerPayload, match: "any" } }, names)).toContain("; or ");
});

test("empty match groups describe their different effects", () => {
  expect(ruleSummary({ ...rule, triggerPayload: { match: "all", conditions: [] } }, names)).toContain("Every transaction");
  expect(ruleSummary({ ...rule, triggerPayload: { match: "any", conditions: [] } }, names)).toContain("No transactions");
});
