import { fmtCents } from "@/lib/money";
import type { Rule, RuleCondition } from "@/lib/rulesTypes";

interface NamedItem { id: string; name: string }
export interface RuleNames { accounts: readonly NamedItem[]; categories: readonly NamedItem[] }

const FIELDS: Record<string, string> = { payee: "Payee", amount: "Amount", date: "Date", account: "Account", category: "Category", smsBody: "Bank message text" };
const OPS: Record<string, string> = { is: "is", isNot: "is not", contains: "contains", oneOf: "is one of", matches: "matches pattern", gt: "is greater than", lt: "is less than", isapprox: "is approximately", between: "is between", inflow: "is positive", outflow: "is negative", month: "is in month", year: "is in year" };

function namedValue(field: string, value: unknown, names: RuleNames): string {
  if (field === "amount" && typeof value === "number") return fmtCents(value);
  const items = field === "account" ? names.accounts : field === "category" ? names.categories : [];
  return items.find((item) => item.id === value)?.name ?? String(value ?? "");
}

function conditionSummary(condition: RuleCondition, names: RuleNames): string {
  const { field, op, value } = condition;
  const values = Array.isArray(value) ? value.map((item) => namedValue(field, item, names)).join(op === "between" ? " and " : ", ") : namedValue(field, value, names);
  return `${FIELDS[field] ?? field} ${OPS[op] ?? op}${values ? ` ${values}` : ""}`;
}

export function ruleSummary(rule: Rule, names: RuleNames): string {
  const conditions = rule.triggerPayload.conditions.map((condition) => conditionSummary(condition, names));
  const when = conditions.length ? conditions.join(rule.triggerPayload.match === "all" ? "; and " : "; or ") : rule.triggerPayload.match === "all" ? "Every transaction" : "No transactions";
  const actions = rule.actionPayload.actions.map((action) => {
    switch (action.type) {
      case "set_category": return `set category to ${namedValue("category", action.value, names)}`;
      case "set_account": return `set account to ${namedValue("account", action.value, names)}`;
      case "set_payee": return `set payee to ${action.value}`;
      case "set_notes": return `${action.value.mode} notes: ${action.value.text}`;
    }
  });
  return `${when} → ${actions.join("; ")}`;
}
