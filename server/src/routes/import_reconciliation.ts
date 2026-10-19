import { monthContaining } from "../month.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { Hono } from "hono";
import { z } from "zod";

import type { AppEnv } from "../app.ts";
import { statementCoverage } from "../statements/coverage.ts";
import { todayInTimezone } from "../time.ts";
import {
  buildStatementReconciliation,
  confirmStatementReconciliation,
} from "../statements/reconciliation.ts";
import { buildStatementInsights } from "../statements/insights.ts";
import { accountExists, monthField, originalAmountField, originalCurrencyField, readJson, registerContracts, transactionDateField, ymdField } from "./_fields.ts";
import { confirmationResponse, insightsResponse, reconciliationResponse } from "./_responses.ts";
import { jsonError } from "../errors.ts";

const MAX_LINES = 2_000;

const lineSchema = z.strictObject({
  lineId: z.string().min(1).max(256),
  importedId: z.string().min(1).max(256),
  date: transactionDateField,
  amountCents: z.number().int().safe(),
  payee: z.string().max(512).nullable(),
  notes: z.string().max(4_096).nullable(),
  categoryHint: z.string().max(80).optional(),
  // A person's category choice for a new row; it outranks rules and the hint.
  // Null books the row with no category.
  categoryId: z.string().min(1).max(256).nullable().optional(),
  // The price the card showed abroad, when the statement line prints it. An
  // annotation: `amountCents` stays what the bank billed in the account currency.
  originalAmountCents: originalAmountField.optional(),
  originalCurrency: originalCurrencyField.optional(),
});

const reconcileSchema = z.strictObject({
  accountId: z.string().min(1),
  lines: z.array(lineSchema).max(MAX_LINES).superRefine((lines, ctx) => {
    const seen = new Set<string>();
    for (const [index, line] of lines.entries()) {
      if (seen.has(line.lineId)) {
        ctx.addIssue({ code: "custom", path: [index, "lineId"], message: `Duplicate lineId: ${line.lineId}` });
      }
      seen.add(line.lineId);
    }
  }),
});

const confirmSchema = reconcileSchema.extend({
  selectedMissingLineIds: z.array(z.string().min(1).max(256)).max(MAX_LINES),
  enrichMatched: z.boolean().default(true),
  // A caller that must not give verdicts sets this: a selected line whose
  // fresh report links a stored row is then a 409, not a conversion.
  refuseConversions: z.boolean().default(false),
});

const insightsSchema = reconcileSchema.extend({
  acknowledgedLedgerOnlyIds: z.array(z.string().min(1).max(256)),
  statementTotalCents: z.number().int().safe().nonnegative().nullable(),
  paymentDueDate: ymdField.nullable(),
  targetMonths: z.number().int().min(1).max(24).default(6),
  historyMonths: z.number().int().min(3).max(24).default(6),
  essentialCategoryIds: z.array(z.string().min(1)).max(2_000).default([]),
  liquidAccountIds: z.array(z.string().min(1)).max(2_000).default([]),
  asOf: ymdField,
});
const coverageQuery = z.strictObject({
  accountId: z.string().min(1),
  fromMonth: monthField.optional(),
  toMonth: monthField.optional(),
});
const coverageResponse = z.strictObject({
  accountId: z.string(),
  fromMonth: monthField,
  toMonth: monthField,
  months: z.array(z.strictObject({
    month: monthField,
    startDate: z.string(),
    endDate: z.string(),
    statementRows: z.number().int().nonnegative(),
    firstDate: z.string().nullable(),
    lastDate: z.string().nullable(),
  })),
  reconciledAt: z.number().int().nullable(),
  reconciledBalanceCents: z.number().int().nullable(),
  reconciledThrough: z.string().nullable(),
});

export const importReconciliationRouter = new Hono<AppEnv>();

importReconciliationRouter.get("/coverage", (c) => {
  const { accountId, fromMonth, toMonth } = coverageQuery.parse(c.req.query());
  const currentMonth = monthContaining(todayInTimezone(c.get("config").timezone), salaryDay(c.get("db")));
  return c.json(statementCoverage(c.get("db"), accountId, currentMonth, fromMonth, toMonth) satisfies z.input<typeof coverageResponse>);
});

importReconciliationRouter.post("/reconcile", async (c) => {
  const input = reconcileSchema.parse(await readJson(c));
  if (!accountExists(c.get("db"), input.accountId)) {
    return jsonError(c, 404, "not_found", "Account not found");
  }
  return c.json(
    buildStatementReconciliation(c.get("db"), input.accountId, input.lines) satisfies z.input<typeof reconciliationResponse>,
  );
});

/** Bounded write: re-runs reconciliation and creates only explicitly selected rows that are still missing or ambiguous. Ledger-only rows are never targets; confident matches only fill empty metadata. */
importReconciliationRouter.post("/confirm", async (c) => {
  const input = confirmSchema.parse(await readJson(c));
  if (!accountExists(c.get("db"), input.accountId)) {
    return jsonError(c, 404, "not_found", "Account not found");
  }
  const selected = new Set(input.selectedMissingLineIds);
  if (selected.size !== input.selectedMissingLineIds.length) {
    return jsonError(c, 400, "invalid_selection", "selectedMissingLineIds contains duplicates");
  }
  const knownLineIds = new Set(input.lines.map((line) => line.lineId));
  for (const id of selected) {
    if (!knownLineIds.has(id)) {
      return jsonError(c, 400, "invalid_selection", `Unknown selected line id: ${id}`);
    }
  }
  return c.json(
    confirmStatementReconciliation(
      c.get("db"),
      input.accountId,
      input.lines,
      selected,
      input.enrichMatched,
      input.refuseConversions,
    ) satisfies z.input<typeof confirmationResponse>,
  );
});

importReconciliationRouter.post("/insights", async (c) => {
  const input = insightsSchema.parse(await readJson(c));
  if (!accountExists(c.get("db"), input.accountId)) {
    return jsonError(c, 404, "not_found", "Account not found");
  }
  const result = buildStatementInsights(c.get("db"), input);
  if (!insightsResponse.safeParse(result).success) throw new Error("Invalid insights response");
  return c.json(result);
});

registerContracts("/api/v1/import", {
  "GET /coverage": { query: coverageQuery, responses: { 200: coverageResponse } },
  "POST /reconcile": { body: reconcileSchema, responses: { 200: reconciliationResponse } },
  "POST /confirm": { body: confirmSchema, responses: { 200: confirmationResponse } },
  "POST /insights": { body: insightsSchema, responses: { 200: insightsResponse } },
});
