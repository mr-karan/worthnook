import { and, eq, gte, isNotNull, isNull, lte } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";

import { textSaysRefund } from "../ai/sms_grounding.ts";
import { parseSms, type SmsCandidate } from "../ai/sms_parser.ts";
import type { AppEnv } from "../app.ts";
import { isUser, listUsers } from "../auth/users.ts";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db/index.ts";
import type { DbOrTx } from "../repos/command.ts";
import { payeeNames } from "../transactions/payees.ts";
import { accounts, categories, rules, smsCaptures, transactions, type CaptureStatus, type SmsCapture } from "../db/schema.ts";
import { newId, recordCommand } from "../repos/command.ts";
import { addDays, dayDiff, nowMs } from "../time.ts";
import { log } from "../log.ts";
import { runRules } from "../rules/engine.ts";
import { ruleActionsSchema, ruleTriggerSchema } from "../rules/schema.ts";
import { enrichMatchedTransaction } from "../sms/enrichment.ts";
import { findDedupeMatch, resolveAccountId, stableSmsId, verifiedBankRef } from "../sms/matching.ts";
import { detectCardPayment } from "../transactions/card_payments.ts";
import { pairOwnTransfer } from "../transactions/own_transfers.ts";
import { resolveCategory } from "../transactions/category_suggester.ts";
import { createTransaction } from "../transactions/mutations.ts";
import { SourceIdentityConflictError } from "../transactions/source_identity.ts";
import { isTrackingKind } from "../accounts/kinds.ts";
import { readJson, registerContracts } from "./_fields.ts";
import { captureEnvelope, ignoredSmsResponse } from "./_responses.ts";
import { jsonError } from "../errors.ts";

export const smsRouter = new Hono<AppEnv>();

/** The full category/payee lists, so the model's category_hint/payee guess resolves to a real id. */
function loadCategoryAndPayeeRefs(db: DbOrTx) {
  const learned = new Map<string, string>();
  for (const row of db.select({ triggerPayload: rules.triggerPayload, actionPayload: rules.actionPayload })
    .from(rules).where(and(eq(rules.enabled, true), eq(rules.triggerType, "learned"))).all()) {
    try {
      const trigger = ruleTriggerSchema.safeParse(JSON.parse(row.triggerPayload));
      const actions = ruleActionsSchema.safeParse(JSON.parse(row.actionPayload));
      if (!trigger.success || !actions.success || trigger.data.match !== "all" ||
        trigger.data.conditions.length !== 1 || actions.data.actions.length !== 1) continue;
      const condition = trigger.data.conditions[0];
      const action = actions.data.actions[0];
      if (condition?.field === "payee" && condition.op === "is" && action?.type === "set_category") {
        learned.set(condition.value.trim().toLowerCase(), action.value);
      }
    } catch { /* Invalid saved rules are not payee memory. */ }
  }
  return {
    categories: db.select({ id: categories.id, name: categories.name }).from(categories).all(),
    payees: payeeNames(db).map(({ name }) => ({
      name, categoryId: learned.get(name.trim().toLowerCase()) ?? null,
    })),
  };
}

/** Shapes the candidate in place, never a financial write; the magnitude is signed first so inflow/outflow conditions match. */
function applyRulesToSmsCandidate(
  db: DbOrTx,
  smsBody: string,
  candidate: SmsCandidate,
) {
  const ruled = runRules(db, {
    smsBody,
    payeeName: candidate.payee,
    categoryId: candidate.categoryId,
    amountCents: candidate.isIncome ? candidate.amountCents : -candidate.amountCents,
    date: candidate.date,
  });
  candidate.payee = ruled.payeeName ?? null;
  candidate.categoryId = ruled.categoryId ?? null;
  return ruled;
}

// Evidence commits before the model runs, keyed by content: two phones share one capture, two transfer legs stay two.
const singleSmsBody = z.strictObject({
  sender: z.string().min(1).max(64),
  body: z.string().min(1).max(4000),
  receivedAt: z.number().int().safe().nonnegative().optional(),
  parseHint: z.string().max(200).optional(),
  capturedBy: z.string().min(1).max(128).optional(),
});

export function captureView(capture: SmsCapture) {
  const { draftJson, ...fields } = capture;
  return { ...fields, draft: draftJson === null ? null : JSON.parse(draftJson) as unknown };
}

function omittedOrUser(db: Db, userId: string | undefined): boolean {
  return userId === undefined || isUser(db, userId);
}

const OPEN_STATUSES: readonly CaptureStatus[] = ["pending", "unreadable"];

/** The model runs outside the command, so each write rechecks the capture and an in-flight parse cannot resurrect a removed one. */
export async function parseCapture(db: Db, config: AppConfig, capture: SmsCapture, hint: string | null) {
  if (!config.ai.enabled) return capture;
  const refs = loadCategoryAndPayeeRefs(db);
  let result;
  try {
    result = await parseSms(config, {
      sender: capture.sender, body: capture.body, receivedAt: capture.receivedAt,
      userHint: hint ?? undefined, categories: refs.categories, payees: refs.payees,
      householdNames: listUsers(db).map((user) => user.name),
    });
  } catch (error) {
    log.warn("sms_parse_unavailable", {
      sender: capture.sender, error: error instanceof Error ? error.message : String(error),
    });
    return capture;
  }

  if (result.status === "not_a_txn") {
    recordCommand(db, (tx) => {
      const current = tx.select().from(smsCaptures).where(eq(smsCaptures.id, capture.id)).get();
      if (current && OPEN_STATUSES.includes(current.status)) {
        tx.delete(smsCaptures).where(eq(smsCaptures.id, capture.id)).run();
      }
    });
    return null;
  }

  if (result.status === "parse_failed" || !result.candidate) {
    return settleCapture(db, capture.id, {
      status: "unreadable", transactionId: null, parseHint: hint, parseError: result.error ?? "parse_failed", draftJson: null,
    });
  }

  const cand = result.candidate;
  const ruled = applyRulesToSmsCandidate(db, capture.body, cand);
  const modelCategoryId = cand.categoryId;
  cand.categoryId = resolveCategory(db, {
    ruledCategoryId: ruled.categoryId, hintId: modelCategoryId,
    payeeName: cand.payee, categories: refs.categories, income: isIncomeCredit(cand, capture.body),
  }).categoryId;
  if (cand.categoryId) {
    cand.categoryHint = refs.categories.find((category) => category.id === cand.categoryId)?.name ?? cand.categoryHint;
  }
  // A tracking account holds no ordinary rows, so a message never books onto one.
  const knownAccounts = db.select({ id: accounts.id, name: accounts.name, kind: accounts.kind, currencyCode: accounts.currencyCode }).from(accounts).all()
    .filter((account) => !isTrackingKind(account.kind));
  const ruledAccount = ruled.accountId ? knownAccounts.find((account) => account.id === ruled.accountId) : undefined;
  if (ruledAccount) cand.accountHint = ruledAccount.name;
  const accountId = ruledAccount?.id ?? resolveAccountId(knownAccounts, cand.accountHint, capture.body);
  // The parser accepts only plan-currency amounts, so a foreign account would store them at the wrong scale.
  const accountCurrency = knownAccounts.find((account) => account.id === accountId)?.currencyCode ?? null;
  // The draft stays on an unreadable capture so the person's form opens prefilled.
  const refusal = accountId === null ? "No matching account"
    : accountCurrency !== null && accountCurrency !== config.defaultCurrency ? "The account is in another currency"
      : cand.grounding.amount === "conflict" ? "The amount is not in the message"
        : cand.grounding.direction === "conflict" ? "The message says the money moved the other way"
          : null;
  if (accountId === null || refusal !== null) {
    return settleCapture(db, capture.id, {
      status: "unreadable", transactionId: null, parseHint: hint, draftJson: JSON.stringify({ ...cand, accountId }), parseError: refusal,
    });
  }
  return bookCapture(db, capture, hint, { ...cand, accountId });
}

type CaptureDraft = SmsCandidate & { accountId: string };
type CaptureOutcome = Pick<SmsCapture, "status" | "transactionId" | "parseHint" | "draftJson" | "parseError">;

/** Writes a parse outcome unless the capture was removed or settled while the model ran. */
function settleCapture(db: DbOrTx, id: string, outcome: CaptureOutcome): SmsCapture | null {
  return recordCommand(db, (tx) => {
    const current = tx.select().from(smsCaptures).where(eq(smsCaptures.id, id)).get();
    if (!current || !OPEN_STATUSES.includes(current.status)) return current ?? null;
    return tx.update(smsCaptures).set({ ...outcome, updatedAt: nowMs() })
      .where(eq(smsCaptures.id, id)).returning().get();
  });
}

/** A credit is income unless the message says money came back on a spend. */
function isIncomeCredit(candidate: Pick<SmsCandidate, "isIncome">, body: string): boolean {
  return candidate.isIncome && !textSaysRefund(body);
}

/** A same-payee, same-amount row within this many days on the account is the same payment. */
const SAME_PAYMENT_DAYS = 2;

/** Books the message unless the account holds its reference or the same payee and amount; a match is linked, filled in and cleared. */
function bookCapture(db: Db, capture: SmsCapture, hint: string | null, draft: CaptureDraft) {
  const { accountId } = draft;
  const originRef = stableSmsId(capture.sender, capture.body, draft);
  const signedAmount = draft.isIncome ? draft.amountCents : -draft.amountCents;
  const settled = (status: "linked" | "confirmed", transactionId: string) => settleCapture(db, capture.id, {
    status, transactionId, parseHint: hint, draftJson: JSON.stringify(draft), parseError: null,
  });
  try {
    return recordCommand(db, (tx) => {
      const current = tx.select().from(smsCaptures).where(eq(smsCaptures.id, capture.id)).get();
      if (!current || !OPEN_STATUSES.includes(current.status)) return current ?? null;
      const match = findDedupeMatch(db, {
        accountId, signedAmount, date: draft.date, originRef, payeeName: draft.payee, source: "sms",
      });
      const samePayment = match.matched && (match.matchType === "exact" || (
        Math.abs(dayDiff(match.target.date, draft.date)) <= SAME_PAYMENT_DAYS &&
        samePayee(match.target.payeeName, draft.payee)));
      if (match.matched && samePayment) {
        enrichMatchedTransaction(db, match.target, { payee: draft.payee, originRef, body: capture.body });
        return settled("linked", match.target.id);
      }
      // A reconciled row or a transfer leg already holds this reference; it is the same payment and stays as it is.
      const claimed = tx.select({ id: transactions.id }).from(transactions)
        .where(and(eq(transactions.accountId, accountId), eq(transactions.originRef, originRef))).get();
      if (claimed) return settled("linked", claimed.id);
      const confirmed = executionPartner(tx, { ...draft, signedAmount, body: capture.body });
      if (confirmed) {
        enrichMatchedTransaction(db, confirmed, { payee: draft.payee, originRef, body: capture.body });
        return settled("linked", confirmed.id);
      }
      const paidLeg = cardPaymentLeg(tx, { ...draft, signedAmount, body: capture.body });
      if (paidLeg) {
        // A leg's notes and reference belong to the pair, so this evidence only clears it.
        tx.update(transactions).set({ cleared: true, updatedAt: nowMs() }).where(eq(transactions.id, paidLeg.id)).run();
        return settled("linked", paidLeg.id);
      }
      const at = nowMs();
      const created = createTransaction(db, {
        id: newId(), accountId, amountCents: signedAmount, date: draft.date, payeeName: draft.payee,
        categoryId: null, notes: null, occurredAt: capture.receivedAt, cleared: true, origin: "sms", originRef,
        createdAt: at, updatedAt: at,
      }, new Set(["accountId"]), { categoryHintId: draft.categoryId ?? undefined, income: isIncomeCredit(draft, capture.body) });
      pairOwnTransfer(db, created.id, {
        bankRef: verifiedBankRef(capture.body, draft.bankRef), text: capture.body, selfTransfer: draft.selfTransfer,
      });
      return settled("confirmed", created.id);
    });
  } catch (error) {
    // Another writer booked the same reference first; that row is this payment.
    if (!(error instanceof SourceIdentityConflictError)) throw error;
    return settled("linked", error.transactionId);
  }
}

/** A bank follows an AutoPay or standing-instruction debit alert with an "executed" message about the same debit. */
const EXECUTION_CONFIRMATION = /\bauto\s*pay\s*(?:\([^)]*\))?\s*success|\bstanding\s+instruction\b[^.]{0,30}\bexecuted\b/i;
const EXECUTION_DAYS = 1;

/** The one booked message of the other kind (alert or confirmation) for this debit; two alerts, or two confirmations, are two payments. */
function executionPartner(db: DbOrTx, input: { accountId: string; signedAmount: number; date: string; body: string }) {
  if (input.signedAmount >= 0) return null;
  const confirmation = EXECUTION_CONFIRMATION.test(input.body);
  const partners = db.select({ row: transactions, body: smsCaptures.body }).from(transactions)
    .innerJoin(smsCaptures, eq(smsCaptures.transactionId, transactions.id))
    .where(and(
      eq(transactions.accountId, input.accountId),
      eq(transactions.amountCents, input.signedAmount),
      eq(transactions.origin, "sms"),
      eq(transactions.reconciled, false),
      isNull(transactions.transferGroupId),
      gte(transactions.date, addDays(input.date, -EXECUTION_DAYS)),
      lte(transactions.date, addDays(input.date, EXECUTION_DAYS)),
    )).all();
  // A row already linked to a message of this kind has its pair.
  const paired = new Set(partners.filter((partner) => EXECUTION_CONFIRMATION.test(partner.body) === confirmation)
    .map((partner) => partner.row.id));
  const open = new Map(partners.filter((partner) => !paired.has(partner.row.id)).map((partner) => [partner.row.id, partner.row]));
  return open.size === 1 ? [...open.values()][0]! : null;
}

/** Issuers send two messages for one card payment; the second names the leg the first already paired, not a new credit. */
function cardPaymentLeg(db: DbOrTx, input: { accountId: string; signedAmount: number; date: string; payee: string | null; body: string }) {
  const account = db.select({ kind: accounts.kind }).from(accounts).where(eq(accounts.id, input.accountId)).get();
  const signal = account && detectCardPayment({
    payeeName: input.payee, notes: input.body, amountCents: input.signedAmount, accountKind: account.kind,
  });
  if (signal?.side !== "card_credit" || signal.confidence !== "strong") return null;
  const legs = db.select().from(transactions).where(and(
    eq(transactions.accountId, input.accountId),
    eq(transactions.amountCents, input.signedAmount),
    isNotNull(transactions.transferGroupId),
    gte(transactions.date, addDays(input.date, -SAME_PAYMENT_DAYS)),
    lte(transactions.date, addDays(input.date, SAME_PAYMENT_DAYS)),
  )).all();
  return legs.length === 1 ? legs[0]! : null;
}

function samePayee(stored: string | null, parsed: string | null): boolean {
  const normalize = (value: string | null) => (value ?? "").trim().toLowerCase();
  return normalize(parsed) !== "" && normalize(stored) === normalize(parsed);
}

smsRouter.post("/ingest", async (c) => {
  const db = c.get("db");
  const config = c.get("config");
  const requested = singleSmsBody.parse(await readJson(c));
  if (!omittedOrUser(db, requested.capturedBy)) {
    return jsonError(c, 400, "unknown_user", "capturedBy must be the id of a user");
  }
  const sourceRef = stableSmsId(requested.sender, requested.body);
  const existing = db.select().from(smsCaptures).where(eq(smsCaptures.sourceRef, sourceRef)).get();
  if (existing && existing.status !== "pending") return c.json({ capture: captureView(existing) });
  const at = nowMs();
  const capture = existing ?? recordCommand(db, (tx) => {
    return tx.insert(smsCaptures).values({
      id: newId(), sender: requested.sender, body: requested.body,
      receivedAt: requested.receivedAt ?? at, capturedBy: requested.capturedBy ?? null,
      sourceRef, status: "pending", parseHint: requested.parseHint ?? null,
      createdAt: at, updatedAt: at,
    }).returning().get();
  });
  const parsed = await parseCapture(db, config, capture, requested.parseHint ?? existing?.parseHint ?? null);
  if (!parsed) return c.json({ status: "not_a_txn", ignored: true });
  return c.json({ capture: captureView(parsed) }, parsed.status === "pending" ? 202 : 200);
});

registerContracts("/api/v1/sms", {
  "POST /ingest": {
    body: singleSmsBody,
    responses: { 200: z.union([captureEnvelope, ignoredSmsResponse]), 202: captureEnvelope },
  },
});
