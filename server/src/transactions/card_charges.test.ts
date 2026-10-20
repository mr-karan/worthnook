import { expect, test } from "vitest";

import { detectCardPayment } from "./card_payments.ts";
import { cardChargeCategoryName, classifyCardCharge, type CardChargeKind } from "./card_charges.ts";

// Narrations as the issuers print them on statements.
const CARD_FIXTURES: Array<[string, number, CardChargeKind | null]> = [
  ["FINANCE CHARGES", -21_210_00, "interest"],
  ["1.75% on all DCC Txn", -312_40, "forex"],
  ["CONSOLIDATED FCY MARKUP FEE", -1_204_55, "forex"],
  ["IGST-VPS2526091234567-RATE 18.0 -27 (Ref# 09999999926091234567890)", -3_817_80, "gst"],
  ["AGGREGATOR EMI - OFFUS CREDIT", 75_964_34, "emi_conversion"],
  ["OFFUS EMI,PRIN 1/9 GOOGLE INDIA DIGITAL", -8_123_11, "emi_principal"],
  ["OFFUS EMI,INT 1/9 GOOGLE INDIA DIGITAL", -1_112_00, "interest"],
  ["PROCNG FEE", -199_00, "processing_fee"],
  ["Foreign Currency Transaction Fee", -88_20, "forex"],
  ["Debit Interest", -4_886_00, "interest"],
  ["DCC Markup", -54_10, "forex"],
  ["GST", -15_88, "gst"],
  ["LATE PAYMENT FEE", -1_000_00, "late_fee"],
  ["MEMBERSHIP FEE", -66_000_00, "annual_fee"],
  ["GST/IGST@18%", -11_880_00, "gst"],
  ["INSTALLMENT PRINCIPAL AMOUNT 2 OF 6", -21_371_00, "emi_principal"],
  ["ANNUAL FEE", -2_500_00, "annual_fee"],
  ["LATE FEE REVERSAL", 1_000_00, "late_fee"],
  ["GOOGLE STORE", -75_964_34, null],
  ["PAYMENT RECEIVED - THANK YOU", 50_000_00, null],
  ["GST PAYMENT CBIC", -40_000_00, null],
  ["CHOCOLATE FACTORY", -450_00, null],
];

test.each(CARD_FIXTURES)("card narration %s classifies as %s", (notes, amountCents, kind) => {
  expect(classifyCardCharge({ payeeName: null, notes, amountCents, accountKind: "credit_card" })).toBe(kind);
});

test("a payee carries the narration as well as notes do", () => {
  expect(classifyCardCharge({ payeeName: "Membership Fee", notes: null, amountCents: -66_000_00, accountKind: "credit_card" }))
    .toBe("annual_fee");
});

test("only card rows classify", () => {
  expect(classifyCardCharge({ payeeName: null, notes: "Debit Interest", amountCents: -100_00, accountKind: "checking" })).toBeNull();
  expect(classifyCardCharge({ payeeName: null, notes: "FINANCE CHARGES", amountCents: 0, accountKind: "credit_card" })).toBeNull();
});

test("a debit naming an EMI without principal wording is not a conversion", () => {
  expect(classifyCardCharge({ payeeName: null, notes: "NO COST EMI", amountCents: -500_00, accountKind: "credit_card" })).toBeNull();
});

test("EMI rows land on Card EMI and costs on Fees", () => {
  expect(cardChargeCategoryName("emi_conversion")).toBe("Card EMI");
  expect(cardChargeCategoryName("emi_principal")).toBe("Card EMI");
  expect(cardChargeCategoryName("gst")).toBe("Fees");
  expect(cardChargeCategoryName(null)).toBeNull();
});

test("the EMI conversion credit is not a card payment", () => {
  expect(detectCardPayment({ payeeName: null, notes: "AGGREGATOR EMI - OFFUS CREDIT", amountCents: 75_964_34, accountKind: "credit_card" }))
    .toBeNull();
});
