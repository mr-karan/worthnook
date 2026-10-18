// What the server sends as `editableFields` (server/src/transactions/editable.ts),
// for fixtures that stand in for its rows.

export const ANNOTATION_FIELDS = [
  "notes", "bookingReference", "documentReference", "rewardPointsUsed", "originalAmountCents", "originalCurrency",
];

export const OPEN_ROW_FIELDS = [
  "accountId", "categoryId", "payeeName", "amountCents", "date", "occurredAt", "cleared", "origin", "originRef",
  "transferAccountId", "transferGroupId", ...ANNOTATION_FIELDS,
];

/** A transfer leg whose other side is not reconciled. */
export const TRANSFER_LEG_FIELDS = OPEN_ROW_FIELDS.filter(
  (field) => !["accountId", "categoryId", "transferAccountId", "transferGroupId"].includes(field),
);
