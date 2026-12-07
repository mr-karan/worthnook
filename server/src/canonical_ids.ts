import { createHash } from "node:crypto";

export const WORTHNOOK_ID_NAMESPACE = "6f4a9d2c-8b1e-5c3a-9f7d-2e6b4a0c1d8f";

function namespaceBytes(namespace: string): Buffer {
  const hex = namespace.replace(/-/g, "");
  if (hex.length !== 32 || /[^0-9a-fA-F]/.test(hex)) {
    throw new Error(`invalid UUID namespace: ${namespace}`);
  }
  return Buffer.from(hex, "hex");
}

export function uuidv5(namespace: string, name: string): string {
  const bytes = createHash("sha1")
    .update(namespaceBytes(namespace))
    .update(Buffer.from(name, "utf8"))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function canonicalCreditCardPaymentCategoryId(accountId: string): string {
  return uuidv5(WORTHNOOK_ID_NAMESPACE, `ccpay:${accountId}`);
}

export function canonicalCreditCardPaymentsGroupId(): string {
  return uuidv5(WORTHNOOK_ID_NAMESPACE, "ccpay-group");
}
