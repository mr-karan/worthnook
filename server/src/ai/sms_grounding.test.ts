import { expect, test } from "vitest";

import {
  extractAmountEvidence,
  groundAmount,
  isPlausibleTransactionDate,
  textDirection,
} from "./sms_grounding.ts";

const INR2 = { currency: "INR", digits: 2 };
const ground = (body: string, cents: number) =>
  groundAmount(body, cents, INR2.currency, INR2.digits);

test("reads the Indian rupee in every spelling a bank uses", () => {
  expect(ground("Spent Rs.352 On HDFC Bank Card 4904 At Taco Bell.", 35_200)).toBe("grounded");
  expect(ground("INR 4299.00 spent on HDFC Bank Card 4904 at Apple Services.", 429_900)).toBe("grounded");
  expect(ground("Spent ₹352.00 On HDFC Bank Card 4904 At Taco Bell.", 35_200)).toBe("grounded");
  expect(ground("Rs 2030 reversed by Some Gateway on 26-05-26", 203_000)).toBe("grounded");
});

test("reads lakh grouping, not western grouping, when the bank writes it", () => {
  expect(ground("Rs.1,23,456.78 debited from A/c XX9639.", 12_345_678)).toBe("grounded");
  expect(ground("Rs.123,456.78 debited from A/c XX9639.", 12_345_678)).toBe("grounded");
  expect(ground("Payment of INR 62,617.64 received on your Credit Card XX2556.", 6_261_764)).toBe("grounded");
});

test("reads the lakh and crore shorthand", () => {
  expect(ground("Rs.1.2L debited from HDFC Bank A/c XX9639.", 12_000_000)).toBe("grounded");
  expect(ground("INR 2.5 Cr credited to A/c XX9639.", 2_500_000_000)).toBe("grounded");
  expect(ground("Rs 15K debited from A/c XX9639.", 1_500_000)).toBe("grounded");
});

test('"Cr" meaning credit does not swallow the figure it follows', () => {
  // "Cr" is the direction marker here, not crore; both readings stay acceptable.
  expect(ground("A/c XX9639 INR 1,500.00 Cr on 01-09-26.", 150_000)).toBe("grounded");
});

test("a bare integer is never evidence for an amount", () => {
  const body = "INR 742.00 spent using ICICI Bank Card XX6001 on 16-Jul-26 on Etsy. Not you? Call 18002586161";
  expect(ground(body, 74_200)).toBe("grounded");
  expect(ground(body, 600_100)).toBe("conflict"); // the card last-4
  expect(ground(body, 1_600)).toBe("conflict"); // the day in "16-Jul-26"
  expect(ground(body, 1_800_258_616_100)).toBe("conflict"); // the care number
});

test("an available balance is not the amount that moved", () => {
  const body = "INR 742.00 spent using ICICI Bank Card XX6001 on Etsy. Avl Bal INR 48500.00";
  expect(ground(body, 74_200)).toBe("grounded");
  expect(ground(body, 4_850_000)).toBe("conflict");
});

test("balance wording is caught on either side of the figure", () => {
  expect(ground("Rs.500.00 spent. Avl Limit: Rs.4,80,000.00", 48_000_000)).toBe("conflict");
  expect(ground("Rs.500.00 spent. Rs.12,000.00 is your available balance", 1_200_000)).toBe("conflict");
  expect(ground("Rs.500.00 spent on Card 4904. Bal Rs.12000", 1_200_000)).toBe("conflict");
});

test("an SMS with no money figure at all leaves the amount unchecked", () => {
  expect(ground("Your card was used at Some Merchant today.", 50_000)).toBe("ungrounded");
});

test("a figure priced in another currency is not evidence for a home-currency amount", () => {
  expect(ground("USD 45.00 spent on Card 4904 at Example.com.", 4_500)).toBe("ungrounded");
});

test("extraction reports the currency token and balance context it saw", () => {
  const found = extractAmountEvidence("INR 742.00 spent at Etsy. Avl Bal INR 48500.00", 2);
  expect(found).toEqual([
    { minorUnits: 74_200, currency: "INR", isBalance: false },
    { minorUnits: 4_850_000, currency: "INR", isBalance: true },
  ]);
});

test("a zero-decimal household currency scales the same text differently", () => {
  // JPY stores no minor digits, so "1,500" is 1500 minor units, not 150000.
  expect(groundAmount("JPY 1,500 spent at Example.", 1_500, "JPY", 0)).toBe("grounded");
  expect(groundAmount("JPY 1,500 spent at Example.", 150_000, "JPY", 0)).toBe("conflict");
});

test("the wording settles debit and credit when it states one", () => {
  expect(textDirection("Rs.50000.00 debited from a/c **1234 on 03-09-26")).toBe("debit");
  expect(textDirection("Spent Rs.352 On HDFC Bank Card 4904")).toBe("debit");
  expect(textDirection("Sent Rs.146.00 from Kotak Bank AC X9876 to friend@example")).toBe("debit");
  expect(textDirection("INR 500.00 credited to your Account XX6001")).toBe("credit");
  expect(textDirection("Rs 2030 reversed by Some Gateway")).toBe("credit");
  expect(textDirection("Payment of INR 62,617.64 received on your Card XX2556")).toBe("credit");
});

test('"Debit Card" and "Credit Card" state no direction on their own', () => {
  expect(textDirection("Your HDFC Bank Debit Card XX4904 has been activated.")).toBeNull();
  expect(textDirection("Your ICICI Bank Credit Card XX6001 statement is ready.")).toBeNull();
});

test("wording that says both or neither settles nothing", () => {
  expect(textDirection("Rs.500 debited and credited back to A/c XX1234.")).toBeNull();
  expect(textDirection("INR 500.00 towards Some Merchant on Card XX6001.")).toBeNull();
});

test("a transaction date sits near the message that reports it", () => {
  expect(isPlausibleTransactionDate("2026-09-10", "2026-09-10")).toBe(true);
  expect(isPlausibleTransactionDate("2026-09-08", "2026-09-10")).toBe(true);
  expect(isPlausibleTransactionDate("2026-09-11", "2026-09-10")).toBe(true);
  expect(isPlausibleTransactionDate("2016-07-16", "2026-09-10")).toBe(false);
  expect(isPlausibleTransactionDate("2027-09-10", "2026-09-10")).toBe(false);
});

test("the currency token attaches through the punctuation issuers put after it", () => {
  expect(ground("Rs:352 spent at Taco Bell.", 35_200)).toBe("grounded");
  expect(ground("INR742.00 spent at Etsy.", 74_200)).toBe("grounded");
  expect(ground("Rs.352/- spent at Taco Bell.", 35_200)).toBe("grounded");
});

const CASES: [string, number][] = [
  ["Spent Rs.352.00 On HDFC Bank Card 4904 At _TACO BELL.. On 2026-05-24:19:24:04.Not You? To Block+Reissue Call 18002586161/SMS BLOCK CC 4904 to 7308080808", 35200],
  ["INR 4299.00 spent on HDFC Bank Card 4904 at billdeskpg.example@hdfcbank on 2026-05-26. Avl Limit INR 4,80,000.00", 429900],
  ["Sent Rs.146.00 from Kotak Bank AC X9876 to friend@example on 06-05-26.UPI Ref 512345678901.", 14600],
  ["Rs 2030.00 reversed/refunded by SOME GATEWAY on 26-05-26 to Card XX4904", 203000],
  ["Dear Customer, Rs.1,250.50 has been debited from A/c XX1234 on 12-08-26 to VPA shop@okhdfcbank. Avl Bal: Rs.45,678.90", 125050],
  ["Your a/c XX1234 is credited INR 85,000.00 on 01-09-26 by SALARY. Avl Bal INR 1,20,345.67", 8500000],
  ["Payment of INR 62,617.64 received on your Axis Bank Credit Card XX2556 via BBPS. Thank you.", 6261764],
  ["ATM withdrawal of Rs 10000 from A/c XX1234 at SOME ATM on 05-09-26. Avl Bal Rs 23456.78", 1000000],
  ["INR 199 charged on your ICICI Bank Card XX6001 for Some Subscription on 03-09-26.", 19900],
  ["Rs.62617.64 debited from HDFC Bank A/c XX9639 on 26-08-26 to CRED.CLUB@AXISB - PAYMENT ON CRED. UPI Ref 522837.", 6261764],
  ["Amt Rs.5,000.00 transferred to A/c XX4321 via IMPS Ref 624512345678 on 10-09-26.", 500000],
  ["Received Rs.2,500.00 in your Paytm Wallet from friend@paytm on 11-09-26. Ref 998877665544", 250000],
];

test("issuer templates ground their own amount", () => {
  const bad = CASES.filter(([body, cents]) => groundAmount(body, cents, "INR", 2) !== "grounded");
  expect(bad.map(([b]) => b.slice(0, 50))).toEqual([]);
});

test("issuer templates state their own direction", () => {
  const bad = CASES.filter(([body]) => textDirection(body) === null);
  expect(bad.map(([b]) => b.slice(0, 50))).toEqual([]);
});
