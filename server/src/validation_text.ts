import type { z } from "zod";

/** Zod's own wording starts with one of these; a message a schema wrote itself is kept as written. */
const VALIDATOR_WORDING = /^(Invalid|Too big|Too small|Unrecognized key)/;

const TYPE_NAMES: Record<string, string> = {
  int: "a whole number",
  number: "a number",
  string: "text",
  boolean: "true or false",
  array: "a list",
  object: "an object",
};

function sizeUnit(origin: string): string | null {
  if (origin === "string") return "characters";
  if (origin === "array" || origin === "set") return "items";
  return null;
}

/** One issue as a short plain-English rule a person can act on, without the field name. */
export function plainIssueText(issue: z.core.$ZodIssue): string {
  if (!VALIDATOR_WORDING.test(issue.message)) return issue.message;
  switch (issue.code) {
    case "invalid_type":
      // Zod reports a missing key as received undefined.
      if (issue.message.endsWith("received undefined")) return "is required";
      return `must be ${TYPE_NAMES[issue.expected] ?? issue.expected}`;
    case "too_big": {
      const unit = sizeUnit(issue.origin);
      if (unit) return `use at most ${issue.maximum} ${unit}`;
      return issue.inclusive ? `must be at most ${issue.maximum}` : `must be less than ${issue.maximum}`;
    }
    case "too_small": {
      const unit = sizeUnit(issue.origin);
      if (unit) return Number(issue.minimum) === 1 ? "must not be empty" : `use at least ${issue.minimum} ${unit}`;
      return issue.inclusive ? `must be at least ${issue.minimum}` : `must be more than ${issue.minimum}`;
    }
    case "invalid_value":
      return issue.values.length === 1
        ? `must be ${String(issue.values[0])}`
        : `must be one of ${issue.values.map(String).join(", ")}`;
    case "invalid_format":
      return issue.format === "date" ? "must be a valid YYYY-MM-DD date"
        : issue.format === "regex" ? "has the wrong format" : `must be a valid ${issue.format}`;
    case "unrecognized_keys":
      return `unknown field${issue.keys.length === 1 ? "" : "s"}: ${issue.keys.join(", ")}`;
    case "invalid_union":
      return "does not match any accepted shape";
    default:
      return issue.message;
  }
}
