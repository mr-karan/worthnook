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

/** Tracking kinds hold one balance a person updates by hand. They are always
 * off-budget and hold only balance adjustments and transfer legs, so no cash
 * flow, spending or plan figure can read them (db/integrity.ts enforces both). */
const TRACKING_KINDS = ["asset", "liability"] as const satisfies readonly AccountKind[];

/** The same list as a SQL `IN (...)` body, for aggregates written as templates. */
export const TRACKING_KINDS_SQL = TRACKING_KINDS.map((kind) => `'${kind}'`).join(", ");

export function isTrackingKind(kind: string): boolean {
  return (TRACKING_KINDS as readonly string[]).includes(kind);
}

export type AccountGroup = "cash" | "credit" | "loans" | "tracking";

/** The grouping the webapp's account navigation uses (`accountNavGroup`). A
 * stored kind this server does not know reads as cash there, so it does here. */
export function accountGroup(kind: string): AccountGroup {
  if (kind === "credit_card") return "credit";
  if (kind === "loan") return "loans";
  if (isTrackingKind(kind)) return "tracking";
  return "cash";
}
