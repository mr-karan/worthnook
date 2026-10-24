import { z } from "zod";

import { CAPTURE_STATUSES, TRANSACTION_ORIGINS } from "../db/schema.ts";
import { PATCH_FIELDS } from "../transactions/editable.ts";

// A `meta.id` makes each shape one OpenAPI component, so a generated client has one Transaction type, not a copy per route.

const text = z.string();
const money = z.number().int();
const nullableText = text.nullable();
const epochMs = money.describe("Epoch milliseconds.");
const ymd = text.describe("YYYY-MM-DD in the household timezone.");
const cents = (description: string) => money.describe(`${description} Signed integer minor units.`);

export const accountResponse = z.object({
  id: text, name: text, kind: text, openingBalanceCents: cents("The balance before the first recorded row, in the account currency."),
  currencyCode: text.describe("The account currency. The plan currency unless the account holds another."),
  openingBalancePlanCents: cents("The opening balance in the plan currency."),
  openingBalancePlanOverrideCents: money.nullable().describe("Storage detail of openingBalancePlanCents. Read that."),
  reconciledBalanceCents: money.nullable().describe("The cleared balance a person last reconciled to, or null."),
  balanceCents: cents("The working balance: the opening balance plus every row that counts as money, in the account currency."),
  clearedBalanceCents: cents("The opening balance plus the cleared rows. clearedBalanceCents + unclearedBalanceCents = balanceCents."),
  unclearedBalanceCents: cents("The rows the bank has not cleared yet."),
  balancePlanCents: cents("balanceCents in the plan currency: the only balance that may be added across accounts."),
  reconciledAt: epochMs.nullable(), onBudget: z.boolean(), archived: z.boolean(), sortOrder: money,
  ownerUserId: nullableText.describe("The user who owns this account, or null for a shared one."),
  statementDay: money.nullable().describe("Credit card billing day, 1 to 31."), paymentDueDay: money.nullable(),
  frozenSince: nullableText.describe("A credit card a person stopped using, from this YYYY-MM-DD date; null while in use."),
  createdAt: epochMs,
}).loose().meta({ id: "Account" });
export const categoryGroupResponse = z.object({ id: text, name: text, isIncome: z.boolean(), sortOrder: money }).loose().meta({ id: "CategoryGroup" });
export const categoryResponse = z.object({
  id: text, name: text, groupId: text, color: money.nullable(), icon: nullableText,
  hidden: z.boolean(), sortOrder: money,
}).loose().meta({ id: "Category" });
export const payeeResponse = z.object({
  name: text.describe("A payee name as transactions write it."),
  useCount: money.describe("How many transactions name this payee."),
}).loose().meta({ id: "Payee" });
export const tagResponse = z.object({ id: text, name: text, color: money.nullable(), createdAt: epochMs }).loose().meta({ id: "Tag" });
const attachedTag = z.object({ id: text, name: text, color: money.nullable() }).meta({ id: "AttachedTag" });
export const transactionResponse = z.object({
  id: text, accountId: text, categoryId: nullableText,
  payeeName: nullableText, amountCents: cents("Negative leaves the account."), date: ymd, occurredAt: epochMs.nullable(),
  notes: nullableText, cleared: z.boolean().describe("The bank's timing: the row has settled."),
  reconciled: z.boolean().describe("A statement or balance reconciliation locked this row's financial fields."),
  origin: z.enum(TRANSACTION_ORIGINS).describe("Who produced the row."),
  originRef: nullableText.describe("The producer's stable id for this row, unique per account; null when a person typed it."),
  transferAccountId: nullableText, transferGroupId: nullableText.describe("Shared by the two legs of one transfer."),
  bookingReference: nullableText.describe("Annotation: a booking or order code. Editable on a reconciled row."),
  documentReference: nullableText.describe("Annotation: the statement or document the row was read from."),
  rewardPointsUsed: money.nonnegative().nullable().describe("Annotation: a count of points, never money; totals ignore it."),
  originalAmountCents: money.positive().nullable().describe("Annotation: the price a merchant showed in originalCurrency, unsigned minor units of that currency. Never added to any total."),
  originalCurrency: nullableText.describe("Annotation: the ISO code of originalAmountCents when it differs from the account currency."),
  planAmountCents: money.describe("The amount in the plan currency, which every total, envelope and report counts. Equals amountCents on a plan-currency account."),
  planAmountOverrideCents: money.nullable().describe("Storage detail of planAmountCents: set only on a foreign-currency account. Read planAmountCents."),
  createdAt: epochMs, updatedAt: epochMs,
  tags: z.array(attachedTag).optional().describe("Attached tags, name order. Present on every read and on the writes that return the stored row."),
  editableFields: z.array(z.enum(PATCH_FIELDS)).optional().describe("The fields PATCH may change on this row without force. A reconciled row keeps its annotations, a transfer leg keeps its account, linkage and empty category, and a leg whose other side is reconciled takes no edit. Present on every read and on the writes that return the stored row."),
}).loose().meta({ id: "Transaction" });
const revisionField = text.describe("Opaque token for the row and its tag membership. Send it back as If-Match on PATCH or PUT tags to refuse a write over a concurrent change.");
export const transactionEnvelope = z.object({ transaction: transactionResponse });
export const revisedTransactionEnvelope = z.object({ transaction: transactionResponse, revision: revisionField });
export const deletedResponse = z.object({ deleted: z.literal(true), id: text });
const categoryTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("monthly"), behavior: z.enum(["set_aside", "refill"]), amountCents: money, dueDay: z.number().int().nullable() }),
  z.object({ kind: z.literal("weekly"), behavior: z.enum(["set_aside", "refill"]), amountCents: money, weekday: z.number().int() }),
  z.object({ kind: z.literal("by_date"), amountCents: money, dueDate: text, repeatMonths: z.number().int().nullable() }),
]);
const targetProgress = z.object({
  neededCents: cents("What the target asks this month's assignment to be."),
  toGoCents: cents("neededCents minus this month's assignment, never negative."),
  dueDate: nullableText.describe("The due date this month works towards, for a by_date target after repeats."),
  expired: z.boolean().describe("A non-repeating by_date target whose due date has passed."),
});
export const budgetPlanResponse = z.object({
  month: text, readyToAssign: money,
  readyToAssignParts: z.object({
    cashCents: cents("Cash in on-budget accounts other than cards."),
    availableCents: cents("Sum of every envelope's Available: money that already has a job."),
    creditOverspentCents: cents("This month's card overspending, as a positive amount; it is card debt, not spent cash."),
    laterAssignedCents: cents("Money assigned to months after this one. Zero for a month before the current month."),
  }).describe("cashCents - availableCents - creditOverspentCents - laterAssignedCents = readyToAssign."),
  targetsNeededCents: cents("Sum of every target's neededCents for the month."),
  underfundedCents: cents("Sum of every target's toGoCents for the month."),
  period: z.object({ startDate: text, endDate: text, elapsedDays: z.number().int(), totalDays: z.number().int() }),
  totals: z.object({ assignedCents: money, activityCents: money, spendingCents: money, monthLeftCents: money, availableCents: money }),
  groups: z.array(z.object({
    groupId: text, groupName: text,
    totals: z.object({ assignedCents: money, activityCents: money, spendingCents: money, monthLeftCents: money, availableCents: money }),
    categories: z.array(z.object({
      categoryId: text, categoryName: text, assignedCents: money, activityCents: money,
      availableCents: money, spendingCents: money, monthLeftCents: money, upcomingCents: money, isCreditCardPayment: z.boolean(),
      cashOverspentCents: cents("Part of a negative Available caused by cash spending; it leaves Ready to Assign next month."),
      creditOverspentCents: cents("Part of a negative Available caused by card spending; it stays as card debt."),
      target: categoryTarget.nullable(), targetProgress: targetProgress.nullable(),
      status: z.enum(["overspent", "overspent_card", "underfunded", "funded", "empty"])
        .describe("The envelope's state, decided by the server. overspent_card is overspending that is only card debt, so it does not come out of Ready to Assign."),
      spend: z.object({
        budgetCents: cents("What the category had to spend this month: spendingCents plus availableCents."),
        percent: z.number().int().nullable().describe("spendingCents as a whole percent of budgetCents; above 100 when overspent. Null with no budget."),
        state: z.enum(["none", "under", "met", "over"])
          .describe("over: availableCents below zero. met: spending used exactly what there was. under: money is left. none: a card payment envelope, or nothing budgeted or spent."),
      }).describe("The spending bar, decided by the server; clients draw it and add nothing."),
    })),
  })),
}).meta({ id: "BudgetPlan" });
export const flowResponse = z.object({
  grossCents: cents("Spending before refunds."), refundsCents: cents("Positive amounts in expense categories; they reduce spending and are never income."),
  spendingCents: cents("grossCents minus refundsCents."), incomeCents: cents("Income only, refunds excluded."),
  unclassifiedInflowCents: cents("Positive income with no category."),
  transfersCents: cents("Transfer outflows, as a positive amount."),
  repaymentsCents: cents("Credit-card and loan repayments, as a positive amount."),
}).loose().meta({ id: "PeriodFlows" });
export const quickEntryResponse = z.object({
  amountCents: money, isIncome: z.boolean(), payeeName: nullableText,
  accountHint: nullableText, accountId: nullableText, categoryHint: nullableText,
  categoryId: nullableText, notes: nullableText, date: nullableText,
  currency: nullableText, confidence: z.number(), confidenceLevel: z.enum(["high", "medium", "low"]),
  amountGrounding: z.enum(["grounded", "ungrounded", "model_only"]),
});
const groundingVerdict = z.enum(["grounded", "ungrounded", "conflict"]);
const cardPaymentSignal = z.object({
  side: z.enum(["bank_debit", "card_credit"]), confidence: z.enum(["strong", "weak"]),
  issuerHint: nullableText.describe("Issuer or card wording found in the text."), matchedOn: text.describe("Which rule fired."),
}).meta({ id: "CardPaymentSignal" });
export const cardPaymentHintResponse = z.object({
  signal: cardPaymentSignal,
  suggestedCounterpartAccountId: nullableText.describe("The card or bank account the wording names, when exactly one fits."),
  counterpartTransactionIds: z.array(text).describe("Unlinked opposite rows on that account within three days."),
}).nullable().describe("Set when the row reads like a card payment that is still counted as spending or income. Send POST /transactions/{id}/convert-to-transfer to make it a transfer.").meta({ id: "CardPaymentHint" });
/** What the model read out of a bank message, with the server's own checks beside it. The server books from it when it names one account. */
const captureDraft = z.object({
  amountCents: money.nonnegative().describe("Unsigned; isIncome gives the direction."), isIncome: z.boolean(), currency: nullableText,
  payee: nullableText, accountHint: nullableText, accountId: nullableText.describe("The account the hint resolved to, or null."),
  categoryHint: nullableText, categoryId: nullableText.describe("Resolved by rules, learned memory, then the hint; null when nothing matched."),
  date: ymd, bankRef: nullableText, confidence: z.number(), confidenceLevel: z.enum(["high", "medium", "low"]),
  parserVersion: money, cardPayment: cardPaymentSignal.nullable(),
  kind: z.enum(["purchase", "income", "card_payment", "refund", "transfer"]).nullable().describe("The model's reading of the flow; advisory."),
  grounding: z.object({ amount: groundingVerdict, direction: groundingVerdict, bankRef: groundingVerdict, date: groundingVerdict })
    .describe("What the raw message corroborates, field by field."),
  selfTransfer: z.boolean().optional().describe("The payee was a household member's name: money moved between the household's own accounts. Absent on captures parsed before it existed."),
}).loose().meta({ id: "CaptureDraft" });
export const captureResponse = z.object({
  id: text, sender: text, body: text.describe("The raw message. Untrusted text."), receivedAt: epochMs,
  capturedBy: nullableText.describe("The user whose phone captured it."), sourceRef: text.describe("Content hash of sender and body; one capture per message."),
  status: z.enum(CAPTURE_STATUSES)
    .describe("pending: not parsed yet. unreadable: the server could not book it, and parseError says why; a person adds it or dismisses it. linked: a stored row already holds it. confirmed: it booked a row."),
  parseHint: nullableText, draft: captureDraft.nullable(), parseError: nullableText,
  transactionId: nullableText, createdAt: epochMs, updatedAt: epochMs,
}).meta({ id: "Capture" });
export const captureEnvelope = z.object({ capture: captureResponse });
export const ignoredSmsResponse = z.object({ status: z.literal("not_a_txn"), ignored: z.literal(true) });
export const registerTotals = z.object({
  inflowCents: money, outflowCents: money, netCents: money,
  metricCents: money.nullable().describe("The Activity metric's figure when metric was sent, else null."), entryCount: money,
  uncategorizedCount: money,
  monthNets: z.array(z.object({ key: text, startDate: text, endDate: text, netCents: money })),
  groupNets: z.array(z.object({ key: text, startDate: text, endDate: text, netCents: money })).describe("Net per filterGrouping bucket; empty for none."),
}).meta({ id: "RegisterTotals" });
export const searchResponse = z.object({
  transactions: z.array(transactionResponse), nextCursor: nullableText.describe("Send back as cursor with the same filters for the next page; null on the last page."),
  totals: z.union([
    registerTotals,
    z.array(z.object({ accountId: text, entries: money, spentCents: money })),
  ]).optional().describe("Only when totals was sent: RegisterTotals for register, per-account rows for accounts. Over every matching row, not this page."),
});

export const reconciliationResponse = z.object({
  accountId: text,
  lines: z.array(z.object({ status: z.enum(["matched", "ambiguous", "missing"]), line: z.object({
    lineId: text, importedId: text, date: text, amountCents: money, payee: nullableText, notes: nullableText,
    categoryHint: text.optional(), categoryId: nullableText.optional(),
  }) }).loose()),
  ledgerOnly: z.array(z.object({ transactionId: text, date: text, amountCents: money, payee: nullableText, notes: nullableText })),
  counts: z.object({ matched: money, ambiguous: money, missing: money, ledgerOnly: money }),
});
export const confirmationResponse = z.object({
  created: money, enriched: money, skipped: money, createdIds: z.array(text),
  createdRows: z.array(z.object({
    lineId: text, transactionId: text, categoryId: nullableText,
    categorySource: z.enum(["person", "rule", "learned", "hint", "dictionary", "history", "none"]),
  })),
});
export const insightsResponse = z.discriminatedUnion("ready", [
  z.object({ ready: z.literal(false), reason: text, reconciliationCounts: reconciliationResponse.shape.counts }),
  z.object({
    ready: z.literal(true), reconciliationCounts: reconciliationResponse.shape.counts,
    upcomingDue: z.object({ available: z.boolean() }).loose(),
    recurringCandidates: z.array(z.object({ cadence: z.enum(["monthly", "annual"]), normalizedPayee: text, amountCents: money }).loose()),
    emergencyFund: z.object({ available: z.boolean() }).loose(),
  }),
]);
