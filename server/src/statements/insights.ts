import {
  and,
  eq,
  gte,
  inArray,
  lte,
  sql,
} from "drizzle-orm";

import type { Db } from "../db/index.ts";
import {
  accounts,
  budgets,
  categories,
  transactions,
} from "../db/schema.ts";
import { canonicalCreditCardPaymentCategoryId } from "../canonical_ids.ts";
import { DomainError } from "../errors.ts";
import { monthContaining, monthKeySql, monthWindow } from "../month.ts";
import { budgetReadWindow } from "../repos/budget_window.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { addMonths, dayDiff, isValidYmd } from "../time.ts";
import { isOrdinaryFlow } from "../transactions/predicates.ts";
import {
  buildStatementReconciliation,
  type ReconcileLineInput,
  type StatementReconciliationReport,
} from "./reconciliation.ts";

export interface StatementInsightsInput {
  accountId: string;
  lines: ReconcileLineInput[];
  acknowledgedLedgerOnlyIds: string[];
  statementTotalCents: number | null;
  paymentDueDate: string | null;
  targetMonths: number;
  historyMonths: number;
  essentialCategoryIds: string[];
  liquidAccountIds: string[];
  asOf: string;
}

export type ReconciliationCounts = StatementReconciliationReport["counts"];

export type DueDateStatus = "upcoming" | "due-today" | "overdue";

export type UpcomingDueInsight =
  | {
      available: false;
      reason: string;
    }
  | {
      available: true;
      statementTotalCents: number;
      paymentDueDate: string;
      paymentCategoryId: string;
      calculationMonth: string;
      cumulativeAssignedCents: number;
      categorizedCardSpendCents: number;
      cardPaymentsCents: number;
      availableCents: number;
      gapCents: number;
      daysRemaining: number;
      status: DueDateStatus;
      fundingStatus: "funded" | "gap";
      formula: string;
    };

export interface RecurringEvidence {
  transactionIds: string[];
  dates: string[];
  intervalDays: number[];
}

export interface RecurringStatementCandidate {
  cadence: "monthly" | "annual";
  basis: "interval" | "fee-text";
  normalizedPayee: string;
  payee: string;
  amountCents: number;
  annualFeeCandidate: boolean;
  evidence: RecurringEvidence;
}

export type EmergencyFundInsight =
  | {
      available: false;
      reason: string;
    }
  | {
      available: true;
      historyMonths: number;
      targetMonths: number;
      historyStartMonth: string;
      historyEndMonth: string;
      monthlyEssentialOutflowCents: number[];
      medianMonthlyEssentialOutflowCents: number;
      targetCents: number;
      liquidOpeningBalanceCents: number;
      liquidActivityCents: number;
      liquidBalanceCents: number;
      gapCents: number;
      formula: string;
    };

export type StatementInsightsResult =
  | {
      ready: false;
      reason: string;
      reconciliationCounts: ReconciliationCounts;
    }
  | {
      ready: true;
      reconciliationCounts: ReconciliationCounts;
      upcomingDue: UpcomingDueInsight;
      recurringCandidates: RecurringStatementCandidate[];
      emergencyFund: EmergencyFundInsight;
    };

interface CalendarDate {
  year: number;
  month: number;
  value: string;
}

const ANNUAL_FEE_TEXT = /\b(?:annual|renewal)\b|\bmembership(?:\s+fees?)?\b/i;

function parseYmd(value: string, field: string): CalendarDate {
  if (!isValidYmd(value)) throw new DomainError(`${field} must be a valid YYYY-MM-DD date`, 400, "invalid_statement_insights");
  return { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)), value };
}

function requireIntegerRange(
  value: number,
  minimum: number,
  maximum: number,
  field: string,
): void {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new DomainError(`${field} must be an integer from ${minimum} to ${maximum}`, 400, "invalid_statement_insights");
  }
}

function normalizePayee(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function medianCents(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  // The ledger has no half minor units, so the even-count average rounds.
  return Math.round((sorted[middle - 1]! + sorted[middle]!) / 2);
}

function buildUpcomingDue(
  db: Db,
  input: StatementInsightsInput,
  account: typeof accounts.$inferSelect,
  asOf: CalendarDate,
): UpcomingDueInsight {
  if (input.statementTotalCents === null || input.paymentDueDate === null) {
    return {
      available: false,
      reason:
        "The statement did not explicitly provide both a positive total and a payment due date.",
    };
  }
  if (!Number.isSafeInteger(input.statementTotalCents)) {
    throw new DomainError("statementTotalCents must be an integer number of minor units", 400, "invalid_statement_insights");
  }
  const due = parseYmd(input.paymentDueDate, "paymentDueDate");
  if (input.statementTotalCents <= 0) {
    return {
      available: false,
      reason: "The statement did not explicitly provide a positive amount due.",
    };
  }
  if (account.kind !== "credit_card") {
    return {
      available: false,
      reason: "Upcoming payment insight is available only for a credit-card account.",
    };
  }

  const paymentCategoryId = canonicalCreditCardPaymentCategoryId(account.id);
  const paymentCategory = db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.id, paymentCategoryId))
    .get();
  if (!paymentCategory) {
    return {
      available: false,
      reason: "The credit card does not have an existing payment envelope.",
    };
  }

  // A past-due statement is evaluated at the as-of month, otherwise at its due month.
  const startDay = salaryDay(db);
  const calculationMonth = monthContaining(input.paymentDueDate > input.asOf ? input.paymentDueDate : input.asOf, startDay);
  const { endDate, freshStartDate, budgetStartMonth } = budgetReadWindow(db, calculationMonth, startDay);
  const cumulativeAssignedCents =
    db
      .select({
        cents: sql<number>`COALESCE(SUM(${budgets.assignedCents}), 0)`,
      })
      .from(budgets)
      .where(
        and(
          eq(budgets.categoryId, paymentCategoryId),
          gte(budgets.month, budgetStartMonth),
          lte(budgets.month, calculationMonth),
        ),
      )
      .get()?.cents ?? 0;

  // Mirrors repos/budget.ts: only categorized, on-budget card spend earmarks payment money.
  const categorizedCardSpendSigned =
    db
      .select({
        cents: sql<number>`COALESCE(SUM(${transactions.planAmountCents}), 0)`,
      })
      .from(transactions)
      .innerJoin(accounts, eq(transactions.accountId, accounts.id))
      .where(
        and(
          eq(accounts.id, account.id),
          eq(accounts.kind, "credit_card"),
          eq(accounts.onBudget, true),
          sql`${transactions.categoryId} IS NOT NULL`,
          isOrdinaryFlow(),
          gte(transactions.date, freshStartDate),
          lte(transactions.date, endDate),
        ),
      )
      .get()?.cents ?? 0;
  const categorizedCardSpendCents = -categorizedCardSpendSigned;

  const cardAccountIds = new Set(
    db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.kind, "credit_card"))
      .all()
      .map((row) => row.id),
  );
  const paymentLegs = db
    .select({
      amountCents: transactions.planAmountCents,
      transferAccountId: transactions.transferAccountId,
    })
    .from(transactions)
    .innerJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(
      and(
        eq(accounts.id, account.id),
        eq(accounts.kind, "credit_card"),
        eq(accounts.onBudget, true),
        sql`${transactions.transferGroupId} IS NOT NULL`,
        sql`${transactions.planAmountCents} > 0`,
        gte(transactions.date, freshStartDate),
        lte(transactions.date, endDate),
      ),
    )
    .all();
  const cardPaymentsCents = paymentLegs.reduce((sum, leg) => {
    if (
      leg.transferAccountId === null ||
      cardAccountIds.has(leg.transferAccountId)
    ) {
      return sum;
    }
    return sum + leg.amountCents;
  }, 0);

  const availableCents =
    cumulativeAssignedCents +
    categorizedCardSpendCents -
    cardPaymentsCents;
  const gapCents = Math.max(0, input.statementTotalCents - availableCents);
  const daysRemaining = dayDiff(due.value, asOf.value);
  const status: DueDateStatus =
    daysRemaining < 0
      ? "overdue"
      : daysRemaining === 0
        ? "due-today"
        : "upcoming";

  return {
    available: true,
    statementTotalCents: input.statementTotalCents,
    paymentDueDate: input.paymentDueDate,
    paymentCategoryId,
    calculationMonth,
    cumulativeAssignedCents,
    categorizedCardSpendCents,
    cardPaymentsCents,
    availableCents,
    gapCents,
    daysRemaining,
    status,
    fundingStatus: gapCents === 0 ? "funded" : "gap",
    formula: `${cumulativeAssignedCents} assigned + ${categorizedCardSpendCents} categorized card spend - ${cardPaymentsCents} card payments = ${availableCents} available; max(0, ${input.statementTotalCents} due - ${availableCents} available) = ${gapCents} gap.`,
  };
}

type StatementTxn = Pick<
  typeof transactions.$inferSelect,
  "id" | "payeeName" | "notes" | "amountCents" | "date"
>;

function intervalEvidence(
  rows: StatementTxn[],
  minimum: number,
  maximum: number,
): RecurringEvidence | null {
  const ordered = [...rows].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
  const selected = new Set<number>();
  const intervalDays: number[] = [];
  for (let index = 1; index < ordered.length; index++) {
    const previous = parseYmd(ordered[index - 1]!.date, "transaction.date");
    const current = parseYmd(ordered[index]!.date, "transaction.date");
    const interval = dayDiff(current.value, previous.value);
    if (interval >= minimum && interval <= maximum) {
      selected.add(index - 1);
      selected.add(index);
      intervalDays.push(interval);
    }
  }
  if (selected.size === 0) return null;
  const evidenceRows = [...selected].sort((a, b) => a - b).map((i) => ordered[i]!);
  return {
    transactionIds: evidenceRows.map((row) => row.id),
    dates: evidenceRows.map((row) => row.date),
    intervalDays,
  };
}

function buildRecurringCandidates(
  db: Db,
  accountId: string,
  report: StatementReconciliationReport,
): RecurringStatementCandidate[] {
  const matchedIds = report.lines.flatMap((item) =>
    item.status === "matched" ? item.transactionIds : [],
  );
  if (matchedIds.length === 0) return [];

  const matchedStatementRows = db
    .select({
      id: transactions.id,
      payeeName: transactions.payeeName,
      notes: transactions.notes,
      amountCents: transactions.planAmountCents,
      date: transactions.date,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.id, matchedIds),
        eq(transactions.accountId, accountId),
        eq(transactions.origin, "statement"),
        sql`${transactions.planAmountCents} < 0`,
      ),
    )
    .all();
  if (matchedStatementRows.length === 0) return [];

  const seededKeys = new Set(
    matchedStatementRows.flatMap((row) => {
      const payee = row.payeeName ? normalizePayee(row.payeeName) : "";
      return payee ? [`${payee}\u0000${Math.abs(row.amountCents)}`] : [];
    }),
  );
  if (seededKeys.size === 0) return [];

  const ledgerRows = db
    .select({
      id: transactions.id,
      payeeName: transactions.payeeName,
      notes: transactions.notes,
      amountCents: transactions.planAmountCents,
      date: transactions.date,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, accountId),
        eq(transactions.origin, "statement"),
        sql`${transactions.planAmountCents} < 0`,
      ),
    )
    .all();

  const groups = new Map<string, StatementTxn[]>();
  for (const row of ledgerRows) {
    if (!row.payeeName) continue;
    const normalized = normalizePayee(row.payeeName);
    if (!normalized) continue;
    const key = `${normalized}\u0000${Math.abs(row.amountCents)}`;
    if (!seededKeys.has(key)) continue;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }

  const candidates: RecurringStatementCandidate[] = [];
  for (const [key, rows] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    const separator = key.lastIndexOf("\u0000");
    const normalizedPayee = key.slice(0, separator);
    const amountCents = Number(key.slice(separator + 1));
    const ordered = [...rows].sort(
      (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
    );
    const payee = ordered[ordered.length - 1]!.payeeName!;
    const monthly = intervalEvidence(ordered, 25, 35);
    if (monthly) {
      candidates.push({
        cadence: "monthly",
        basis: "interval",
        normalizedPayee,
        payee,
        amountCents,
        annualFeeCandidate: false,
        evidence: monthly,
      });
    }

    const annual = intervalEvidence(ordered, 330, 400);
    const feeRows = ordered.filter((row) =>
      ANNUAL_FEE_TEXT.test(`${row.payeeName ?? ""} ${row.notes ?? ""}`),
    );
    if (annual || feeRows.length > 0) {
      const evidence = annual ?? {
        transactionIds: feeRows.map((row) => row.id),
        dates: feeRows.map((row) => row.date),
        intervalDays: [],
      };
      candidates.push({
        cadence: "annual",
        basis: annual ? "interval" : "fee-text",
        normalizedPayee,
        payee,
        amountCents,
        annualFeeCandidate: feeRows.length > 0,
        evidence,
      });
    }
  }
  return candidates;
}

function requireKnownIds(
  db: Db,
  table: typeof categories | typeof accounts,
  ids: string[],
  field: string,
): void {
  const unique = [...new Set(ids)];
  const known = new Set(
    db
      .select({ id: table.id })
      .from(table as typeof accounts)
      .where(inArray(table.id, unique))
      .all()
      .map((row) => row.id),
  );
  const unknown = unique.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new DomainError(`${field} contains unknown ids: ${unknown.join(", ")}`, 400, "invalid_statement_insights");
  }
}

function buildEmergencyFund(
  db: Db,
  input: StatementInsightsInput,
): EmergencyFundInsight {
  if (
    input.essentialCategoryIds.length === 0 ||
    input.liquidAccountIds.length === 0
  ) {
    return {
      available: false,
      reason:
        "Essential categories and liquid accounts must both be selected explicitly.",
    };
  }

  const essentialCategoryIds = [...new Set(input.essentialCategoryIds)];
  const liquidAccountIds = [...new Set(input.liquidAccountIds)];
  requireKnownIds(db, categories, essentialCategoryIds, "essentialCategoryIds");
  requireKnownIds(db, accounts, liquidAccountIds, "liquidAccountIds");

  const startDay = salaryDay(db);
  const currentKey = monthContaining(input.asOf, startDay);
  const historyStartMonth = addMonths(currentKey, -input.historyMonths);
  const historyEndMonth = addMonths(currentKey, -1);
  const historyStartDate = monthWindow(historyStartMonth, startDay).startDate;
  const historyEndDate = monthWindow(historyEndMonth, startDay).endDate;

  const monthlyRows = db
    .select({
      month: monthKeySql(transactions.date, startDay),
      cents: sql<number>`COALESCE(SUM(-${transactions.planAmountCents}), 0)`,
    })
    .from(transactions)
    .where(
      and(
        inArray(transactions.categoryId, essentialCategoryIds),
        sql`${transactions.planAmountCents} < 0`,
        isOrdinaryFlow(),
        gte(transactions.date, historyStartDate),
        lte(transactions.date, historyEndDate),
      ),
    )
    .groupBy(monthKeySql(transactions.date, startDay))
    .all();
  const outflowByMonth = new Map(
    monthlyRows.map((row) => [row.month, row.cents]),
  );
  const monthlyEssentialOutflowCents = Array.from(
    { length: input.historyMonths },
    (_, offset) => outflowByMonth.get(addMonths(historyStartMonth, offset)) ?? 0,
  );
  const medianMonthlyEssentialOutflowCents = medianCents(
    monthlyEssentialOutflowCents,
  );
  const targetCents =
    medianMonthlyEssentialOutflowCents * input.targetMonths;

  const liquidOpeningBalanceCents =
    db
      .select({
        cents: sql<number>`COALESCE(SUM(${accounts.openingBalancePlanCents}), 0)`,
      })
      .from(accounts)
      .where(inArray(accounts.id, liquidAccountIds))
      .get()?.cents ?? 0;
  const liquidActivityCents =
    db
      .select({
        cents: sql<number>`COALESCE(SUM(${transactions.planAmountCents}), 0)`,
      })
      .from(transactions)
      .where(
        and(
          inArray(transactions.accountId, liquidAccountIds),
          lte(transactions.date, input.asOf),
        ),
      )
      .get()?.cents ?? 0;
  const liquidBalanceCents =
    liquidOpeningBalanceCents + liquidActivityCents;
  const gapCents = Math.max(0, targetCents - liquidBalanceCents);

  return {
    available: true,
    historyMonths: input.historyMonths,
    targetMonths: input.targetMonths,
    historyStartMonth,
    historyEndMonth,
    monthlyEssentialOutflowCents,
    medianMonthlyEssentialOutflowCents,
    targetCents,
    liquidOpeningBalanceCents,
    liquidActivityCents,
    liquidBalanceCents,
    gapCents,
    formula: `median([${monthlyEssentialOutflowCents.join(", ")}]) = ${medianMonthlyEssentialOutflowCents}; ${medianMonthlyEssentialOutflowCents} × ${input.targetMonths} months = ${targetCents} target; ${liquidOpeningBalanceCents} opening + ${liquidActivityCents} activity = ${liquidBalanceCents} liquid; max(0, ${targetCents} - ${liquidBalanceCents}) = ${gapCents} gap.`,
  };
}

export function buildStatementInsights(
  db: Db,
  input: StatementInsightsInput,
): StatementInsightsResult {
  const report = buildStatementReconciliation(db, input.accountId, input.lines);
  const currentLedgerOnlyIds = new Set(
    report.ledgerOnly.map((line) => line.transactionId),
  );
  const acknowledgedLedgerOnlyIds = new Set(
    input.acknowledgedLedgerOnlyIds,
  );
  const unknownAcknowledgements = [...acknowledgedLedgerOnlyIds].filter(
    (id) => !currentLedgerOnlyIds.has(id),
  );
  if (unknownAcknowledgements.length > 0) {
    throw new DomainError(
      `acknowledgedLedgerOnlyIds contains unknown transaction ids: ${unknownAcknowledgements.join(", ")}`,
      400,
      "invalid_statement_insights",
    );
  }
  if (report.counts.missing > 0 || report.counts.ambiguous > 0) {
    return {
      ready: false,
      reason:
        "Statement insights require every statement row to be matched without ambiguity.",
      reconciliationCounts: report.counts,
    };
  }
  const unacknowledgedLedgerOnlyCount = [...currentLedgerOnlyIds].filter(
    (id) => !acknowledgedLedgerOnlyIds.has(id),
  ).length;
  if (unacknowledgedLedgerOnlyCount > 0) {
    return {
      ready: false,
      reason:
        "Statement insights require every ledger-only entry in the current reconciliation " +
        `to be reviewed and explicitly acknowledged; ${unacknowledgedLedgerOnlyCount} remain.`,
      reconciliationCounts: report.counts,
    };
  }

  requireIntegerRange(input.historyMonths, 3, 24, "historyMonths");
  requireIntegerRange(input.targetMonths, 1, 24, "targetMonths");
  const asOf = parseYmd(input.asOf, "asOf");
  for (const [index, line] of input.lines.entries()) {
    parseYmd(line.date, `lines[${index}].date`);
    if (!Number.isSafeInteger(line.amountCents)) {
      throw new DomainError(`lines[${index}].amountCents must be an integer`, 400, "invalid_statement_insights");
    }
  }

  const account = db
    .select()
    .from(accounts)
    .where(eq(accounts.id, input.accountId))
    .get();
  if (!account) throw new DomainError(`Unknown account id: ${input.accountId}`, 404, "account_not_found");

  return {
    ready: true,
    reconciliationCounts: report.counts,
    upcomingDue: buildUpcomingDue(db, input, account, asOf),
    recurringCandidates: buildRecurringCandidates(db, input.accountId, report),
    emergencyFund: buildEmergencyFund(db, input),
  };
}
