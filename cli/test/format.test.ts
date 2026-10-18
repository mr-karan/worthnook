import { describe, expect, it } from "vitest";

import {
  configureCurrency,
  formatMoney,
  majorToMinor,
  table,
} from "../src/format.ts";

describe("majorToMinor", () => {
  it("converts whole rupees", () => {
    expect(majorToMinor("450")).toBe(45000);
  });

  it("converts rupees with paise", () => {
    expect(majorToMinor("450.50")).toBe(45050);
    expect(majorToMinor("450.5")).toBe(45050);
    expect(majorToMinor("0.01")).toBe(1);
  });

  it("handles negatives and surrounding whitespace", () => {
    expect(majorToMinor("-12.5")).toBe(-1250);
    expect(majorToMinor("  99  ")).toBe(9900);
  });

  it("rejects malformed amounts", () => {
    expect(() => majorToMinor("abc")).toThrow(/Invalid amount/);
    expect(() => majorToMinor("1.234")).toThrow(/Invalid amount/);
    expect(() => majorToMinor("1,000")).toThrow(/Invalid amount/);
    expect(() => majorToMinor("")).toThrow(/Invalid amount/);
  });
});

describe("formatMoney", () => {
  it("formats with the rupee sign and two paise digits", () => {
    expect(formatMoney(45000)).toBe("₹450.00");
    expect(formatMoney(1)).toBe("₹0.01");
    expect(formatMoney(0)).toBe("₹0.00");
  });

  it("uses Indian digit grouping", () => {
    expect(formatMoney(12345678)).toBe("₹1,23,456.78");
    expect(formatMoney(100000000)).toBe("₹10,00,000.00");
  });

  it("keeps the sign in front of the symbol for negatives", () => {
    expect(formatMoney(-123456)).toBe("-₹1,234.56");
  });

  it("round-trips with majorToMinor", () => {
    expect(formatMoney(majorToMinor("450.50"))).toBe("₹450.50");
  });
});

describe("negotiated currencies", () => {
  it("round-trips zero-decimal JPY exactly", () => {
    configureCurrency("JPY");
    expect(majorToMinor("450")).toBe(450);
    expect(() => majorToMinor("1.5")).toThrow(/0 decimal places/);
    expect(formatMoney(450)).toContain("450");
    configureCurrency("INR");
  });

  it("round-trips three-decimal KWD exactly", () => {
    configureCurrency("KWD");
    expect(majorToMinor("12.345")).toBe(12345);
    expect(() => majorToMinor("12.3456")).toThrow(/3 decimal places/);
    expect(formatMoney(12345)).toContain("12.345");
    configureCurrency("INR");
  });

  it("rejects scientific notation and unsafe values", () => {
    configureCurrency("USD");
    expect(() => majorToMinor("1e3")).toThrow(/Invalid amount/);
    expect(() => majorToMinor("9007199254740991.00")).toThrow(/safe integer/);
    configureCurrency("INR");
  });
});

describe("table", () => {
  it("aligns columns and draws a header rule", () => {
    const out = table(
      ["Name", "Amount"],
      [
        ["a", "1"],
        ["bb", "22"],
      ],
      ["l", "r"],
    );
    const lines = out.split("\n");
    expect(lines[0]).toBe("Name  Amount");
    expect(lines[1]).toBe("----  ------");
    expect(lines[2]).toBe("a          1");
    expect(lines[3]).toBe("bb        22");
  });
});

describe("majorToMinor for another currency", () => {
  it("uses the scale it is given, whole yen and thousandths of a dinar", () => {
    expect(majorToMinor("3500", "JPY", 0)).toBe(3500);
    expect(() => majorToMinor("35.5", "JPY", 0)).toThrow(/at most 0 decimal places/);
    expect(majorToMinor("12.345", "KWD", 3)).toBe(12345);
    expect(majorToMinor("42.1", "USD", 2)).toBe(4210);
  });
});
