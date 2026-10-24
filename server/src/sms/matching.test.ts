import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import type { SmsGrounding } from "../ai/sms_grounding.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { findDedupeMatch, resolveAccountId, stableSmsId, verifiedBankRef } from "./matching.ts";
import { memoryDatabase } from "../db/test_database.ts";

function makeDb(): Db {
  const sqlite = memoryDatabase();
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder: "./drizzle" });
  return db;
}

const at = 1_700_000_000_000;

function addAccount(db: Db, id: string) {
  db.insert(schema.accounts)
    .values({ id, name: id, createdAt: at })
    .run();
}

test("one bank-reference check grounds spaced references but rejects short or invented fragments", () => {
  expect(verifiedBankRef("IMPS Ref no 6245 1234 5678.", "624512345678")).toBe("624512345678");
  expect(verifiedBankRef("RRN: 1234-5678-9012", "123456789012")).toBe("123456789012");
  expect(verifiedBankRef("UPI Ref 522837.", "522837")).toBe("522837");
  expect(verifiedBankRef("UPI Ref 522837.", "999888777666")).toBeNull();
  expect(verifiedBankRef("Card XX6001", "6001")).toBeNull();
  expect(verifiedBankRef("Rs 1,23,456.78 debited", "1,23,456.78")).toBeNull();
  expect(verifiedBankRef("Rs 1234.50 debited", "Rs 1234.50")).toBeNull();
  expect(verifiedBankRef("debited on 16-09-2026", "16-09-2026")).toBeNull();
  expect(verifiedBankRef("debited on 16-Sep-2026", "16-Sep-2026")).toBeNull();
  expect(stableSmsId("BANK", "IMPS Ref no 6245 1234 5678.", { bankRef: "624512345678" }))
    .toBe("sms:ref:624512345678");
});

test("findDedupeMatch (fuzzy-amount pass): a row the SAME feed already identified is not claimable", () => {
  const db = makeDb();
  addAccount(db, "a1");
  db.insert(schema.transactions)
    .values({
      id: "shop-one",
      accountId: "a1",
      amountCents: -500_00,
      date: "2026-04-10",
      payeeName: "Shop One",
      origin: "sms",
      originRef: "sms:one",
      createdAt: at,
      updatedAt: at,
    })
    .run();

  // A DIFFERENT payment: same amount, next day, another shop, another source id.
  const result = findDedupeMatch(db, {
    accountId: "a1",
    signedAmount: -500_00,
    date: "2026-04-11",
    originRef: "sms:two",
    payeeName: "Shop Two",
    source: "sms",
  });
  // Claiming it would enrich Shop One and drop Shop Two entirely.
  expect(result.matched).toBe(false);
});

test("findDedupeMatch: an equal amount at a different payee is fuzzy, never exact", () => {
  const db = makeDb();
  addAccount(db, "a1");
  db.insert(schema.transactions)
    .values({
      id: "shop-one",
      accountId: "a1",
      amountCents: -500_00,
      date: "2026-04-10",
      payeeName: "Shop One",
      origin: "manual",
      createdAt: at,
      updatedAt: at,
    })
    .run();

  const result = findDedupeMatch(db, {
    accountId: "a1",
    signedAmount: -500_00,
    date: "2026-04-11",
    originRef: "sms:two",
    payeeName: "Shop Two",
    source: "sms",
  });
  // The amount fallback still finds it, but the match type signals a guess; SMS ingest links it only with the same payee within two days.
  expect(result).toMatchObject({ matched: true, matchType: "fuzzy-amount" });
});

test("findDedupeMatch (fuzzy-amount pass): a row ANOTHER feed identified stays a candidate", () => {
  const db = makeDb();
  addAccount(db, "a1");
  // A row holds ONE source identity, so the SMS for a statement-booked payment can never carry it; excluding the row would book the spend twice.
  db.insert(schema.transactions)
    .values({
      id: "shop-one",
      accountId: "a1",
      amountCents: -500_00,
      date: "2026-04-10",
      payeeName: "Shop One",
      origin: "statement",
      originRef: "statement:l1",
      createdAt: at,
      updatedAt: at,
    })
    .run();

  const result = findDedupeMatch(db, {
    accountId: "a1",
    signedAmount: -500_00,
    date: "2026-04-10",
    originRef: "sms:ref:REF123",
    payeeName: "Shop One",
    source: "sms",
  });
  // A guess, never an identity: the SMS route needs the same payee within two days to link it.
  expect(result).toMatchObject({ matched: true, matchType: "fuzzy-amount" });
});

// A hallucinated or mis-copied bankRef would collide different payments, so the message text is the evidence.

function smsCandidate(bankRef: string | null) {
  return {
    amountCents: 500_00,
    isIncome: false,
    currency: "INR",
    payee: "Shop One",
    accountHint: null,
    categoryHint: null,
    categoryId: null,
    date: "2026-04-10",
    bankRef,
    confidence: 0.95,
    parserVersion: 7,
    cardPayment: null,
    kind: "purchase" as const,
    grounding: {
      amount: "grounded",
      direction: "grounded",
      bankRef: bankRef ? "grounded" : "ungrounded",
      date: "grounded",
    } satisfies SmsGrounding,
    selfTransfer: false,
  };
}

const BODY_ONE =
  "Sent Rs.500.00 from Bank AC X1111 to shop-one@upi on 10-04-26. UPI Ref 402511110000. Not You? Call 1800000000";
const BODY_TWO =
  "Sent Rs.500.00 from Bank AC X1111 to shop-two@upi on 11-04-26. UPI Ref 402522220000. Not You? Call 1800000000";

test("stableSmsId: a reference the SMS actually prints is the identity", () => {
  expect(stableSmsId("BANKSMS", BODY_ONE, smsCandidate("402511110000"))).toBe(
    "sms:ref:402511110000",
  );
});

test("stableSmsId: a reference the SMS never printed is discarded, not trusted", () => {
  const invented = stableSmsId("BANKSMS", BODY_ONE, smsCandidate("999999999999"));
  expect(invented).not.toContain("999999999999");
  expect(invented).toBe(stableSmsId("BANKSMS", BODY_ONE, smsCandidate(null)));
});

test("stableSmsId: one invented reference cannot collide two different payments", () => {
  const first = stableSmsId("BANKSMS", BODY_ONE, smsCandidate("999999999999"));
  const second = stableSmsId("BANKSMS", BODY_TWO, smsCandidate("999999999999"));
  expect(first).not.toBe(second);
});

test("stableSmsId: a reference copied with different casing is still verified", () => {
  const body = "Rs.500.00 debited. Ref No abc123xyz on 10-04-26";
  expect(stableSmsId("BANKSMS", body, smsCandidate("ABC123XYZ"))).toBe(
    "sms:ref:ABC123XYZ",
  );
});

test("stableSmsId: a fragment too short to name one payment is not an identity", () => {
  // "500" occurs in the body but is the amount.
  const shortRef = stableSmsId("BANKSMS", BODY_ONE, smsCandidate("500"));
  expect(shortRef).toBe(stableSmsId("BANKSMS", BODY_ONE, smsCandidate(null)));
});

test.each(["5123 4567 8901", "5123-4567-8901", "512345678901"])("canonicalises bank reference %s", (bankRef) => {
  expect(stableSmsId("BANK", "UPI Ref 512345678901", { bankRef })).toBe("sms:ref:512345678901");
});
test("canonicalises alphabetic bank references", () => {
  expect(stableSmsId("BANK", "UPI Ref ABC123XYZ99", { bankRef: "abc123xyz99" })).toBe("sms:ref:ABC123XYZ99");
});

const ledger = [
  { id: "hdfc-savings", name: "HDFC Savings ••1111" },
  { id: "hdfc-card", name: "HDFC Card ••2222" },
  { id: "icici-savings", name: "ICICI Savings ••0333" },
  { id: "amex", name: "Amex Card ••4444" },
  { id: "amex-platinum", name: "Amex Platinum ••5555" },
  { id: "sbi", name: "SBI Savings ••6666" },
  { id: "cash", name: "Cash" },
];

test("an account resolves from the masked digits the bank prints, whatever the model calls it", () => {
  // Synthetic templates in each issuer's real shape; digits, amounts and merchants are invented.
  const cases: Array<[string, string | null, string]> = [
    ["Spent Rs.250 On HDFC Bank Card 2222 At SOME SHOP On 2026-10-01:10:00:00.Not You? SMS BLOCK CC 2222 to 7300000000", "HDFC Card x2222", "hdfc-card"],
    ["HDFC Bank:Rs. 500.00 debited from a/c *1111 on 02/10/26 to a/c **9876 (UPI Ref No. 100000000001).", "HDFC Bank a/c x1111", "hdfc-savings"],
    ["Bill Paid: SOMEPOSTPAID of Rs. 300.00 paid from HDFC Bank Account xxXXXXXXXXXX1111 via SmartPay.", null, "hdfc-savings"],
    ["ICICI Bank Acc XX333 debited Rs. 1,000.00 on 22-Oct-26 SOME RENT.Avl Bal Rs. 5,000.00.", "ICICI Bank x333", "icici-savings"],
    ["Alert: You've spent INR 1,200.00 on your AMEX card ** 14444 at SOME SHOP on 15 October 2026.", "AMEX Card x14444", "amex"],
    ["Alert: You've spent INR 700.00 on your AMEX card ** 75555 at SOME SHOP on 16 October 2026.", "AMEX Card x75555", "amex-platinum"],
    ["Your A/C XXXXX716666 Debited INR 10,000.00 on 05/10/26 -Transferred to Mr. SOMEONE. Avl Balance INR 2,000.00-SBI", "SBI A/C x6666", "sbi"],
    ["PAYMENT OF Rs. 900.00 RECEIVED TOWARDS YOUR CREDIT CARD ENDING WITH 2222 ON 5-10-2026.YOUR AVAILABLE LIMIT IS RS. 1000.00", null, "hdfc-card"],
  ];
  for (const [body, hint, expected] of cases) {
    expect(resolveAccountId(ledger, hint, body), body).toBe(expected);
  }
});

test("an exact name still wins, and digits the message never ties to one account resolve nothing", () => {
  expect(resolveAccountId(ledger, "Cash", "Rs 50 paid")).toBe("cash");
  // An amount, a phone number or a card the ledger lacks is not an account number.
  expect(resolveAccountId(ledger, null, "Rs 2222.00 paid. Call 1800111122 for help")).toBeNull();
  expect(resolveAccountId(ledger, "ICICI Card x9001", "INR 300.00 spent using ICICI Bank Card XX9001 on 03-Oct-26")).toBeNull();
  expect(resolveAccountId(ledger, null, "Tax 2222 due")).toBeNull();
  // A move between two own accounts prints both; only the hint's digits pick the side this message is about.
  const both = "Rs. 100.00 debited from a/c *1111 on 02/10/26 to a/c **6666 (UPI Ref No. 100000000002).";
  expect(resolveAccountId(ledger, "HDFC a/c x1111", both)).toBe("hdfc-savings");
  expect(resolveAccountId(ledger, "HDFC", both)).toBeNull();
});
