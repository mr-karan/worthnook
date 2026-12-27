import { expect, test } from "vitest";

import type { Transaction } from "@/lib/types";
import { inversePatch, rowPatch } from "./rowPatch";

const row: Transaction = {
  id: "t", accountId: "bank", categoryId: "food", payeeName: "Swiggy", amountCents: -340_00, date: "2026-12-05", occurredAt: null,
  notes: null, cleared: true, origin: "manual", transferAccountId: null, transferGroupId: null, recurrenceId: null, tags: [], createdAt: 1, updatedAt: 1,
};
const same = { date: row.date, payeeName: "Swiggy", accountId: "bank", categoryId: "food", notes: "", amountCents: -340_00 };

test("an edit sends only what changed, and its undo restores each old value", () => {
  expect(rowPatch(row, same)).toEqual({});
  const all = { date: "2026-12-06", payeeName: " ", accountId: "card", categoryId: null, notes: " Lunch ", amountCents: 50_00 };
  const patch = rowPatch(row, all)!;
  expect(patch).toEqual({ date: "2026-12-06", payeeName: null, accountId: "card", categoryId: null, notes: "Lunch", amountCents: 50_00 });
  expect(inversePatch(row, patch)).toEqual({
    date: row.date, payeeName: "Swiggy", accountId: "bank", categoryId: "food", notes: null, amountCents: -340_00,
  });
  expect(inversePatch(row, { notes: "Lunch" })).toEqual({ notes: null });
});

test("an unreadable amount blocks the whole edit", () => {
  expect(rowPatch(row, { ...same, notes: "Lunch", amountCents: null })).toBeNull();
});

test("a transfer never sends an account or a category", () => {
  expect(rowPatch({ ...row, transferGroupId: "g", categoryId: null }, { ...same, accountId: "card", notes: "Rent share" })).toEqual({ notes: "Rent share" });
});
