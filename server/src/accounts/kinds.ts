import { z } from "zod";

const ACCOUNT_KINDS = [
  "savings",
  "checking",
  "credit_card",
  "cash",
  "wallet",
  "loan",
  "asset",
  "liability",
] as const;

export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const accountKindSchema = z.enum(ACCOUNT_KINDS);

/** Always off-budget with only adjustments and transfer legs, so no cash flow, spending or plan figure reads them (db/integrity.ts enforces). */
const TRACKING_KINDS = ["asset", "liability"] as const satisfies readonly AccountKind[];

/** The same list as a SQL `IN (...)` body, for aggregates written as templates. */
export const TRACKING_KINDS_SQL = TRACKING_KINDS.map((kind) => `'${kind}'`).join(", ");

export function isTrackingKind(kind: string): boolean {
  return (TRACKING_KINDS as readonly string[]).includes(kind);
}

export type AccountGroup = "cash" | "credit" | "loans" | "tracking";

/** Matches the webapp's `accountNavGroup`: an unknown stored kind reads as cash there, so it does here. */
export function accountGroup(kind: string): AccountGroup {
  if (kind === "credit_card") return "credit";
  if (kind === "loan") return "loans";
  if (isTrackingKind(kind)) return "tracking";
  return "cash";
}
