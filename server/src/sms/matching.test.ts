import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { expect, test } from "vitest";

import type { SmsGrounding } from "../ai/sms_grounding.ts";
import type { Db } from "../db/index.ts";
import * as schema from "../db/schema.ts";
import { findDedupeMatch, stableSmsId, verifiedBankRef } from "./matching.ts";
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
