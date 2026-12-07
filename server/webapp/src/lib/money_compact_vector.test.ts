/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

import { fmtCompact, setActiveCurrencyMetadata } from "./money";

// Guards the webapp against cross_runtime_vectors/money_compact.json; it does not claim every renderer rounds the same.

interface Vectors {
  format: string;
  cases: Array<{
    description: string;
    minorUnits: number;
    currencyCode: string;
    minorDigits: number;
    expected: { webapp: string };
  }>;
}

const vectors = JSON.parse(
  readFileSync(new URL("../../../../cross_runtime_vectors/money_compact.json", import.meta.url), "utf8"),
) as Vectors;

describe("shared money-compact vector", () => {
  test("vector format is the frozen v1 corpus", () => {
    expect(vectors.format).toBe("worthnook-money-compact-v1");
  });

  for (const v of vectors.cases) {
    test(`fmtCompact: ${v.description}`, () => {
      setActiveCurrencyMetadata(v.currencyCode, v.minorDigits);
      expect(fmtCompact(v.minorUnits)).toBe(v.expected.webapp);
    });
  }
});
