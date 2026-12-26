import { createHash } from "node:crypto";

const NAMESPACE = Buffer.from("6f4a9d2c8b1e5c3a9f7d2e6b4a0c1d8f", "hex");

/** A version 5 UUID in Worthnook's own namespace: the same name always gives the same id. */
export function stableId(name: string): string {
  const bytes = createHash("sha1")
    .update(NAMESPACE)
    .update(Buffer.from(name, "utf8"))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function canonicalCreditCardPaymentCategoryId(accountId: string): string {
  return stableId(`ccpay:${accountId}`);
}

export function canonicalCreditCardPaymentsGroupId(): string {
  return stableId("ccpay-group");
}
