import { createHash } from "node:crypto";

import type { Transaction } from "../db/schema.ts";

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
    .join(",")}}`;
}

export function transactionRevision(row: Transaction): string {
  return createHash("sha256").update(stable(row)).digest("hex");
}
