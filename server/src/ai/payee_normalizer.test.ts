import { expect, test } from "vitest";

import { normalizePayee } from "./payee_normalizer.ts";

test.each([
  ["Amazon Pay In R", "Amazon Pay"],
  ["AMAZON PAY INDIA", "Amazon Pay"],
  ["Amazon Pay", "Amazon Pay"],
  ["Amazon Seller Services Pvt", "Amazon"],
  ["Google India Digital Services", "Google Play"],
  ["Swiggy Limited", "Swiggy"],
  ["Swiggy India Pvt", "Swiggy"],
  ["Swiggy Instamart", "Swiggy Instamart"],
  ["Bundl Technologies Pvt Ltd", "Swiggy"],
  ["Zomato Media Pvt", "Zomato"],
  ["Blink Commerce Private Limited", "Blinkit"],
  ["Uber India Systems", "Uber"],
  ["PPSL TRANSPO", "Paytm Transport"],
])("billing name %s reads as %s", (raw, clean) => {
  expect(normalizePayee(raw)).toBe(clean);
});

test("an unknown merchant passes through trimmed", () => {
  expect(normalizePayee("  Taco Bell ")).toBe("Taco Bell");
});

test("null and blank payees stay null", () => {
  expect(normalizePayee(null)).toBeNull();
  expect(normalizePayee("   ")).toBeNull();
});
