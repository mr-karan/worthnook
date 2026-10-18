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
      .toBe("Source: SMS. Bank or import evidence has cleared this row.");
    expect(rowProvenanceSummary(transaction({ origin: "manual" })))
      .toBe("Source: Manual. No bank or import evidence has cleared this row yet.");
    expect(rowProvenanceSummary(transaction({ reconciled: true })))
      .not.toContain(bookkeepingState(transaction({ cleared: true })));
  });
});
