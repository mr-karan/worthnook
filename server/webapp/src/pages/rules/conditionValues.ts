import { isIsoDate } from "@/lib/dates";
import { formatMajorUnits, parseMajorUnits } from "@/lib/money";
import type { RuleCondition } from "@/lib/rulesTypes";

export interface CondRow {
  field: string;
  op: string;
  value: string;
  upper?: string;
}

export function conditionRow(condition: RuleCondition): CondRow {
  const { field, op, value } = condition;
  if (field === "amount") {
    if (Array.isArray(value)) {
      return { field, op, value: formatMajorUnits(Number(value[0])), upper: formatMajorUnits(Number(value[1])) };
    }
    return { field, op, value: typeof value === "number" ? formatMajorUnits(value) : "" };
  }
  return { field, op, value: Array.isArray(value) ? value.join(",") : String(value ?? "") };
}

type ConditionResult = { condition: RuleCondition; error?: never } | { condition?: never; error: string };

export function parseCondition(row: CondRow): ConditionResult {
  const { field, op } = row;
  const raw = row.value.trim();
  if (field === "amount" && (op === "inflow" || op === "outflow")) return { condition: { field, op } };
  if (!raw) return { error: "Enter a value." };
  let value: unknown = raw;
  if (field === "amount") {
    const lower = parseMajorUnits(raw, { allowNegative: true, allowZero: true });
    if (lower === null) return { error: "Enter a valid amount in your household currency." };
    if (op === "between") {
      const upper = parseMajorUnits(row.upper ?? "", { allowNegative: true, allowZero: true });
      if (upper === null) return { error: "Enter both range amounts." };
      if (lower > upper) return { error: "Minimum must not exceed maximum." };
      value = [lower, upper];
    } else value = lower;
  } else if (field === "date") {
    if (op === "is") {
      if (!isIsoDate(raw)) return { error: "Enter a valid date as YYYY-MM-DD." };
    } else {
      const number = Number(raw);
      const min = op === "month" ? 1 : 1970;
      const max = op === "month" ? 12 : 9999;
      if (!/^\d+$/.test(raw) || !Number.isInteger(number) || number < min || number > max) {
        return { error: `Enter a whole number from ${min} to ${max}.` };
      }
      value = number;
    }
  } else if (op === "oneOf") {
    const values = raw.split(",").map((item) => item.trim());
    if (values.some((item) => !item)) return { error: "Enter a value between each comma." };
    value = values;
  }
  return { condition: { field, op, value } };
}
