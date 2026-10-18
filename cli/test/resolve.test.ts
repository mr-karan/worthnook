import { describe, expect, it } from "vitest";

import { payeeField, resolveByName, type Payee } from "../src/resolve.ts";

const accounts = [
  { id: "a1", name: "HDFC Savings" },
  { id: "a2", name: "HDFC Credit Card" },
  { id: "a3", name: "Cash" },
];

describe("resolveByName", () => {
  it("matches by exact id", () => {
    expect(resolveByName(accounts, "a2", "account").id).toBe("a2");
  });

  it("matches by exact name, case-insensitively", () => {
    expect(resolveByName(accounts, "cash", "account").id).toBe("a3");
  });

  it("matches by a unique name prefix", () => {
    expect(resolveByName(accounts, "HDFC S", "account").id).toBe("a1");
  });

  it("throws on an ambiguous prefix and lists candidates", () => {
    expect(() => resolveByName(accounts, "HDFC", "account")).toThrow(
      /Ambiguous account/,
    );
  });

  it("throws when nothing matches", () => {
    expect(() => resolveByName(accounts, "sbi", "account")).toThrow(
      /No account matching/,
    );
  });
});

describe("payeeField", () => {
  const payees: Payee[] = [
    { name: "Blinkit", useCount: 3 },
    { name: "Swiggy", useCount: 1 },
  ];

  it("takes the ledger's spelling of an existing payee", () => {
    expect(payeeField(payees, "blinkit")).toEqual({ payeeName: "Blinkit" });
  });

  it("passes an unknown name through as a new payee name", () => {
    expect(payeeField(payees, "Zepto")).toEqual({ payeeName: "Zepto" });
  });

  it("returns nothing for an empty query", () => {
    expect(payeeField(payees, "")).toEqual({});
  });
});
