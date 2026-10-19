import { describe, expect, test } from "vitest";

import type { Transaction } from "@/lib/types";

import {
  bookkeepingState,
  isNotableSource,
  rowProvenanceSummary,
  transactionSource,
} from "./provenance";

function transaction(patch: Partial<Transaction> = {}): Transaction {
  return {
    id: "txn",
    date: "2026-06-12",
    occurredAt: null,
    payeeName: "Goibibo",
    amountCents: -4_215_00,
    notes: null,
    accountId: "card",
    categoryId: "travel",
    ...patch,
  } as Transaction;
}

describe("row provenance", () => {
  test("distinguishes assistant-authored rows from hand-entered rows", () => {
    const assistant = transactionSource(transaction({ origin: "mcp" }));
    expect(assistant.kind).toBe("mcp");
    expect(assistant.description).toContain("agent tool");
    expect(isNotableSource(assistant.kind)).toBe(true);
    expect(rowProvenanceSummary(transaction({ origin: "mcp" }))).toContain("Assistant");
    expect(transactionSource(transaction({ origin: "manual" })).kind).toBe("manual");
  });

  test("names a row a recurring schedule created", () => {
    const scheduled = transactionSource(transaction({ origin: "recurrence" }));
    expect(scheduled.label).toBe("Recurring");
    expect(isNotableSource(scheduled.kind)).toBe(false);
  });


  test("keeps reconciliation distinct from cleared and from uncleared", () => {
    expect(bookkeepingState(transaction({ reconciled: true, cleared: true }))).toBe("reconciled");
    expect(bookkeepingState(transaction({ cleared: true }))).toBe("cleared");
    expect(bookkeepingState(transaction({}))).toBe("uncleared");
  });
});


describe("what a register row prints and what it only announces", () => {
  test("names on the row only the sources that change the next action", () => {
    for (const origin of ["reconcile", "transfer"] as const) {
      expect(isNotableSource(transactionSource(transaction({ origin })).kind), origin).toBe(true);
    }
    // Capture provenance is on nearly every row, so the row does not stamp it.
    for (const origin of ["manual", "statement", "sms", "recurrence"] as const) {
      expect(isNotableSource(transactionSource(transaction({ origin })).kind), origin).toBe(false);
    }
  });

  test("every row keeps a complete spoken reading of its source and clearing state", () => {
    expect(rowProvenanceSummary(transaction({ origin: "statement", cleared: true, reconciled: true })))
      .toBe("Source: Statement. Confirmed against a bank balance, so its financial fields are locked.");
    expect(rowProvenanceSummary(transaction({ origin: "sms", cleared: true })))
      .toBe("Source: Bank message. Cleared: the bank has posted this payment. It is in the cleared balance.");
    expect(rowProvenanceSummary(transaction({ origin: "manual" })))
      .toBe("Source: Manual. Not cleared yet. It is not in the cleared balance until a bank message or statement line matches it.");
    expect(rowProvenanceSummary(transaction({ reconciled: true })))
      .not.toContain(bookkeepingState(transaction({ cleared: true })));
  });
});

describe("a row a person typed", () => {
  test("never claims bank evidence, cleared or not", () => {
    for (const cleared of [true, false]) {
      for (const origin of ["manual", undefined, "mcp", "transfer", "recurrence", "reconcile"] as const) {
        const summary = rowProvenanceSummary(transaction({ origin, cleared }));
        expect(summary, `${origin} ${cleared}`).not.toMatch(/bank has posted|bank or import evidence/i);
      }
    }
    expect(rowProvenanceSummary(transaction({ origin: "manual", cleared: true })))
      .toBe("Source: Manual. You entered this by hand, so it counts as cleared: the money has moved. It is in the cleared balance.");
  });

  test("bank evidence says the bank posted it", () => {
    expect(rowProvenanceSummary(transaction({ origin: "statement", cleared: true }))).toContain("the bank has posted");
    expect(rowProvenanceSummary(transaction({ origin: "sms", cleared: false })))
      .toBe("Source: Bank message. The bank has not posted this payment yet. It is not in the cleared balance.");
  });
});
