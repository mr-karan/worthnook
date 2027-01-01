import { knownName } from "../merchants/brands.ts";
import { payeeFromStatement } from "../merchants/statement.ts";

/** Billing names ("Bundl Technologies", "Amazon Pay In R") read as the merchant people know. */
export function normalizePayee(payee: string | null): string | null {
  const trimmed = payee?.trim();
  if (!trimmed) return null;
  return payeeFromStatement(trimmed) ?? knownName(trimmed) ?? trimmed;
}
