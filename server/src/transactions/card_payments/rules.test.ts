import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

import { detectCardPayment, extractIssuerHint, resolveCardAccount } from "./rules.ts";

interface Vectors {
  format: string;
  detectCardPayment: Array<{
    description: string;
    payeeName: string | null;
    notes: string | null;
    amountCents: number;
    accountKind: string;
    expected: { side: string; confidence: string; issuerHint: string | null; matchedOn: string } | null;
  }>;
  extractIssuerHint: Array<{ description: string; text: string; expected: string | null }>;
  resolveCardAccount: Array<{
    description: string;
    issuerHint: string | null;
    candidates: Array<{ id: string; name: string; kind: string }>;
    expected: string | null;
  }>;
}

const vectors = JSON.parse(
  readFileSync(new URL("../../../../cross_runtime_vectors/card_payments.json", import.meta.url), "utf8"),
) as Vectors;

describe("shared card-payment vectors", () => {
  test("vector format is the frozen v1 corpus", () => {
    expect(vectors.format).toBe("worthnook-card-payments-v1");
  });

  for (const v of vectors.detectCardPayment) {
    test(`detectCardPayment: ${v.description}`, () => {
      const signal = detectCardPayment({
        payeeName: v.payeeName,
        notes: v.notes,
        amountCents: v.amountCents,
        accountKind: v.accountKind,
      });
      expect(signal).toEqual(v.expected);
    });
  }

  for (const v of vectors.extractIssuerHint) {
    test(`extractIssuerHint: ${v.description}`, () => {
      expect(extractIssuerHint(v.text)).toBe(v.expected);
    });
  }

  for (const v of vectors.resolveCardAccount) {
    test(`resolveCardAccount: ${v.description}`, () => {
      expect(resolveCardAccount(v.issuerHint, v.candidates)).toBe(v.expected);
    });
  }
});
