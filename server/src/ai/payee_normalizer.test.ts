import { expect, test } from "vitest";

import { normalizePayee } from "./payee_normalizer.ts";

const owners = ["Alex Example"];

test.each([
  ["Amazon Pay In R", "Amazon Pay"],
  ["AMAZON PAY INDIA", "Amazon Pay"],
  ["Amazon Pay", "Amazon Pay"],
  ["Amazon Seller Services Pvt", "Amazon"],
  ["Google India Digital Services", "Google Play"],
  ["Swiggy Limited", "Swiggy"],
  ["Bundl Technologies Pvt Ltd", "Swiggy"],
  ["Zomato Media Pvt", "Zomato"],
  ["Blink Commerce Private Limited", "Blinkit"],
  ["Uber India Systems", "Uber"],
  ["PPSL TRANSPO", "Paytm Transport"],
])("truncated merchant %s → %s", (raw, clean) => {
  expect(normalizePayee(raw, owners)).toEqual({ payee: clean, isSelf: false });
});

test("an unknown merchant passes through trimmed", () => {
  expect(normalizePayee("  Taco Bell ", owners)).toEqual({ payee: "Taco Bell", isSelf: false });
});

test("the account holder's own name is recognised as self, ignoring case and punctuation", () => {
  expect(normalizePayee("ALEX EXAMPLE", owners)).toEqual({ payee: null, isSelf: true });
  expect(normalizePayee("Alex  Example.", owners)).toEqual({ payee: null, isSelf: true });
});

test("a payee that merely contains the owner's first name is not self", () => {
  expect(normalizePayee("Alex Stores", owners)).toEqual({ payee: "Alex Stores", isSelf: false });
});

test("default placeholder profile names never match a real merchant", () => {
  expect(normalizePayee("Person 1", ["Person 1", "Person 2"])).toEqual({ payee: null, isSelf: true });
  expect(normalizePayee("Amazon", ["Person 1"])).toEqual({ payee: "Amazon", isSelf: false });
});

test("null and blank payees stay null", () => {
  expect(normalizePayee(null, owners)).toEqual({ payee: null, isSelf: false });
  expect(normalizePayee("   ", owners)).toEqual({ payee: null, isSelf: false });
});
