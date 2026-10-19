import { expect, test } from "vitest";

import type { Transaction } from "@/lib/types";
import { ANNOTATION_FIELDS, OPEN_ROW_FIELDS } from "@/test/editableFields";

import { rowPatch } from "./rowPatch";

const committed: Transaction = {
  id: "t", date: "2026-09-15", occurredAt: null, payeeName: "Fresh Mart", amountCents: -1_200_00,
  notes: null, accountId: "savings", categoryId: "food", editableFields: OPEN_ROW_FIELDS,
};
const everythingChanged = { date: "2026-09-16", payeeName: "Other", accountId: "card", categoryId: null, notes: "A note", amountCents: -5_00 };

test("an open row sends every changed field", () => {
  expect(rowPatch(committed, everythingChanged)).toEqual({
    date: "2026-09-16", payeeName: "Other", accountId: "card", categoryId: null, notes: "A note", amountCents: -5_00,
  });
});

test("only the fields the server lists travel, and a locked amount cannot block the edit", () => {
  const reconciled = { ...committed, editableFields: ANNOTATION_FIELDS };
  expect(rowPatch(reconciled, everythingChanged)).toEqual({ notes: "A note" });
  expect(rowPatch(reconciled, { ...everythingChanged, amountCents: null })).toEqual({ notes: "A note" });
  expect(rowPatch({ ...committed, editableFields: undefined }, everythingChanged)).toEqual({});
});
