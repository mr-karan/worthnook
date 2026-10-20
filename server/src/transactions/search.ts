import { monthContaining, monthWindow } from "../month.ts";
import { salaryDay } from "../repos/salary_day.ts";
import { isOrdinaryFlow } from "./predicates.ts";
import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { z } from "zod";

import type { Db } from "../db/index.ts";
import { transactionTags, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import { periodFlowsByAccount } from "../repos/overview.ts";
import { isValidYmd } from "../time.ts";
import { ACTIVITY_METRICS, activityBucket, activityContributions, activityMetricPredicate, type ActivityMetric } from "./activity_metrics.ts";

function uncategorisedPredicate(): SQL {
  return and(isNull(transactions.categoryId), isOrdinaryFlow())!;
}

const INTEGER_RE = /^-?\d+$/;
const POSITIVE_INTEGER_RE = /^[1-9]\d*$/;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

class TransactionSearchValidationError extends DomainError {
  constructor(message: string) {
    super(message, 400, "invalid_search");
  }
}

const cursorSchema = z.strictObject({
  v: z.literal(1),
  date: z.string(),
  occurredAt: z.number().int().safe().nullable(),
  createdAt: z.number().int().safe(),
  id: z.string().min(1),
});

type SearchCursor = z.infer<typeof cursorSchema>;

export type TransactionSearchParams = {
  query?: string;
  startDate?: string;
  endDate?: string;
  accountIds?: string[];
  categoryIds?: string[];
  metric?: string;
  totals?: string;
  filterPayeeNames?: string[];
  filterStatuses?: string[];
  filterTypes?: string[];
  filterFlow?: string;
  filterGrouping?: string;
  excludeCategoryIds?: string[];
  excludeUncategorised?: string;
  tagIds?: string[];
  minAmountCents?: string;
  maxAmountCents?: string;
  uncategorised?: string;
  cursor?: string;
  limit?: string;
};

export type TransactionSearchResult = {
  transactions: Array<typeof transactions.$inferSelect>;
  nextCursor: string | null;
  totals?: RegisterTotals | AccountActivity[];
};

export type RegisterTotals = {
  inflowCents: number;
  outflowCents: number;
  netCents: number;
  metricCents: number | null;
  entryCount: number;
  uncategorizedCount: number;
  groupNets: Array<{ key: string; netCents: number; startDate: string; endDate: string }>;
  monthNets: Array<{ key: string; netCents: number; startDate: string; endDate: string }>;
};

export type AccountActivity = { accountId: string; entries: number; spentCents: number };

function parseDate(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  if (!isValidYmd(value)) {
    throw new TransactionSearchValidationError(
      `${name} must be a valid YYYY-MM-DD date`,
    );
  }
  return value;
}

function parseInteger(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  if (!INTEGER_RE.test(value)) {
    throw new TransactionSearchValidationError(`${name} must be an integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new TransactionSearchValidationError(
      `${name} must be a safe integer`,
    );
  }
  return parsed;
}

function parseLimit(value: string | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (!POSITIVE_INTEGER_RE.test(value)) {
    throw new TransactionSearchValidationError(
      `limit must be an integer between 1 and ${MAX_LIMIT}`,
    );
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed > MAX_LIMIT) {
    throw new TransactionSearchValidationError(
      `limit must be an integer between 1 and ${MAX_LIMIT}`,
    );
  }
  return parsed;
}

function encodeCursor(row: typeof transactions.$inferSelect): string {
  const cursor: SearchCursor = {
    v: 1,
    date: row.date,
    occurredAt: row.occurredAt,
    createdAt: row.createdAt,
    id: row.id,
  };
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: string | undefined): SearchCursor | undefined {
  if (value === undefined) return undefined;
  try {
    if (
      value.length === 0 ||
      value.length > 2048 ||
      !/^[A-Za-z0-9_-]+$/.test(value)
    ) {
      throw new Error("invalid encoding");
    }
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value) {
      throw new Error("non-canonical encoding");
    }
    const parsed = cursorSchema.parse(JSON.parse(bytes.toString("utf8")));
    if (!isValidYmd(parsed.date)) throw new Error("invalid cursor date");
    return parsed;
  } catch {
    throw new TransactionSearchValidationError("cursor is malformed");
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function afterCursor(cursor: SearchCursor): SQL {
  const afterCreated = or(
    lt(transactions.createdAt, cursor.createdAt),
    and(
      eq(transactions.createdAt, cursor.createdAt),
      lt(transactions.id, cursor.id),
    ),
  )!;

  const afterOccurred =
    cursor.occurredAt === null
      ? and(isNull(transactions.occurredAt), afterCreated)!
      : or(
          isNull(transactions.occurredAt),
          lt(transactions.occurredAt, cursor.occurredAt),
          and(eq(transactions.occurredAt, cursor.occurredAt), afterCreated),
        )!;

  return or(
    lt(transactions.date, cursor.date),
    and(eq(transactions.date, cursor.date), afterOccurred),
  )!;
}

/** Fetches one extra row to tell a full final page from one with a successor. */
export function searchTransactions(
  db: Db,
  raw: TransactionSearchParams,
): TransactionSearchResult {
  const startDate = parseDate(raw.startDate, "startDate");
  const endDate = parseDate(raw.endDate, "endDate");
  const minAmountCents = parseInteger(raw.minAmountCents, "minAmountCents");
  const maxAmountCents = parseInteger(raw.maxAmountCents, "maxAmountCents");
  const limit = parseLimit(raw.limit);
  const cursor = decodeCursor(raw.cursor);
  if (raw.metric !== undefined && !ACTIVITY_METRICS.includes(raw.metric as ActivityMetric)) {
    throw new TransactionSearchValidationError("metric is not a supported Activity metric");
  }

  if (raw.query !== undefined && raw.query.length > 512) {
    throw new TransactionSearchValidationError(
      "query must be at most 512 characters",
    );
  }
  if (startDate && endDate && startDate > endDate) {
    throw new TransactionSearchValidationError(
      "startDate must be on or before endDate",
    );
  }
  if (
    minAmountCents !== undefined &&
    maxAmountCents !== undefined &&
    minAmountCents > maxAmountCents
  ) {
    throw new TransactionSearchValidationError(
      "minAmountCents must be less than or equal to maxAmountCents",
    );
  }
  if (raw.totals !== undefined && raw.totals !== "register" && raw.totals !== "accounts") {
    throw new TransactionSearchValidationError("totals must be register or accounts");
  }
  if (raw.totals && (!startDate || !endDate)) {
    throw new TransactionSearchValidationError("totals require startDate and endDate");
  }
  for (const status of raw.filterStatuses ?? []) {
    if (!["cleared", "uncleared", "reconciled"].includes(status))
      throw new TransactionSearchValidationError("invalid filter status");
  }
  for (const type of raw.filterTypes ?? []) {
    if (!["standard", "transfer", "reconciliation"].includes(type))
      throw new TransactionSearchValidationError("invalid filter type");
  }
  if (raw.filterFlow && !["all", "in", "out", "spend"].includes(raw.filterFlow))
    throw new TransactionSearchValidationError("invalid filter flow");
  if (raw.filterGrouping && !["date", "month", "year", "none"].includes(raw.filterGrouping))
    throw new TransactionSearchValidationError("invalid filter grouping");

  const conditions: SQL[] = [];
  if (raw.metric) conditions.push(activityMetricPredicate(raw.metric as ActivityMetric));
  if (raw.query !== undefined && raw.query.length > 0) {
    const pattern = `%${escapeLike(raw.query.toLocaleLowerCase("en-US"))}%`;
    conditions.push(sql<boolean>`lower(coalesce(${transactions.payeeName}, '') || ' ' || coalesce(${transactions.notes}, '') || ' ' || coalesce(${transactions.bookingReference}, '') || ' ' || coalesce(${transactions.documentReference}, '')) like ${pattern} escape ${"\\"}`);
  }
  if (startDate) conditions.push(gte(transactions.date, startDate));
  if (endDate) conditions.push(lte(transactions.date, endDate));
  if (raw.accountIds?.length) conditions.push(inArray(transactions.accountId, raw.accountIds));
  if (raw.categoryIds?.length) conditions.push(inArray(transactions.categoryId, raw.categoryIds));
  if (raw.uncategorised === "true") conditions.push(uncategorisedPredicate());
  const tagIds = [...new Set((raw.tagIds ?? []).filter((id) => id.length > 0))];
  if (tagIds.length > 0) {
    // EXISTS, not a join: a join would give a multi-tag row several cursor slots.
    conditions.push(sql<boolean>`exists (
      select 1 from ${transactionTags}
      where ${transactionTags.transactionId} = ${transactions.id}
        and ${transactionTags.tagId} in ${tagIds}
    )`);
  }
  if (minAmountCents !== undefined)
    conditions.push(gte(transactions.planAmountCents, minAmountCents));
  if (maxAmountCents !== undefined)
    conditions.push(lte(transactions.planAmountCents, maxAmountCents));
  const registerFilters = registerFilterConditions(raw);
  const totals = raw.totals === "register"
    ? registerTotals(db, conditions, raw, registerFilters)
    : raw.totals === "accounts"
      ? accountActivity(db, startDate!, endDate!)
      : undefined;
  conditions.push(...registerFilters);
  if (cursor) conditions.push(afterCursor(cursor));

  const rows = db
    .select()
    .from(transactions)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(
      desc(transactions.date),
      desc(transactions.occurredAt),
      desc(transactions.createdAt),
      desc(transactions.id),
    )
    .limit(limit + 1)
    .all();

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    transactions: page,
    nextCursor: hasMore ? encodeCursor(page.at(-1)!) : null,
    ...(totals === undefined ? {} : { totals }),
  };
}

function safeTotal(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError("Transaction total exceeds the safe integer range");
  return value === 0 ? 0 : value;
}

function accountActivity(db: Db, startDate: string, endDate: string): AccountActivity[] {
  const rows = db.select({
    accountId: transactions.accountId,
    entries: sql<number>`count(*)`,
  }).from(transactions).where(and(gte(transactions.date, startDate), lte(transactions.date, endDate)))
    .groupBy(transactions.accountId).all();
  const spending = periodFlowsByAccount(db, startDate, endDate);
  return rows.map(({ accountId, entries }) => ({
    accountId,
    entries,
    spentCents: spending.get(accountId) ?? 0,
  }));
}

function registerFilterConditions(raw: TransactionSearchParams): SQL[] {
  const conditions: SQL[] = [];
  if (raw.filterPayeeNames?.length) conditions.push(inArray(transactions.payeeName, raw.filterPayeeNames));
  if (raw.filterStatuses?.length) {
    const status = raw.filterStatuses.map((value) => value === "reconciled"
      ? eq(transactions.reconciled, true)
      : value === "cleared"
        ? and(eq(transactions.cleared, true), eq(transactions.reconciled, false))!
        : and(eq(transactions.cleared, false), eq(transactions.reconciled, false))!);
    conditions.push(or(...status)!);
  }
  if (raw.filterTypes?.length) {
    const types = raw.filterTypes.map((value) => value === "transfer"
      ? isNotNull(transactions.transferGroupId)
      : value === "reconciliation"
        ? and(isNull(transactions.transferGroupId), eq(transactions.origin, "reconcile"))!
        : isOrdinaryFlow());
    conditions.push(or(...types)!);
  }
  if (raw.filterFlow === "in") conditions.push(sql`${transactions.planAmountCents} > 0`);
  if (raw.filterFlow === "out") conditions.push(sql`${transactions.planAmountCents} < 0`);
  if (raw.filterFlow === "spend") conditions.push(and(
    isOrdinaryFlow(),
    sql`${activityBucket} in ('gross', 'refunds')`,
  )!);
  if (raw.excludeCategoryIds?.length) conditions.push(or(isNull(transactions.categoryId),
    notInArray(transactions.categoryId, raw.excludeCategoryIds))!);
  if (raw.excludeUncategorised === "true") conditions.push(isNotNull(transactions.categoryId));
  return conditions;
}

type NetGroup = RegisterTotals["groupNets"][number];

/** Sums day nets into groups in date order; `window` names each group's dates. */
function rollUp(days: Array<{ date: string; netCents: number }>, keyOf: (date: string) => string,
  window: (key: string) => { startDate: string; endDate: string }): NetGroup[] {
  const groups = new Map<string, number>();
  for (const day of days) {
    const key = keyOf(day.date);
    groups.set(key, (groups.get(key) ?? 0) + day.netCents);
  }
  return [...groups].map(([key, netCents]) => ({ key, netCents: safeTotal(netCents), ...window(key) }));
}

// Months, years and the range total are sums of day nets, so the filtered rows are read once.
function registerTotals(db: Db, base: SQL[], raw: TransactionSearchParams, filters: SQL[]): RegisterTotals {
  const conditions = [...base, ...filters];
  const days = db.select({
    date: transactions.date,
    entryCount: sql<number>`count(*)`,
    inflowCents: sql<number>`coalesce(sum(case when ${activityContributions}
      and ${transactions.planAmountCents} > 0 then ${transactions.planAmountCents} else 0 end), 0)`,
    outflowCents: sql<number>`coalesce(sum(case when ${activityContributions}
      and ${transactions.planAmountCents} < 0 then ${transactions.planAmountCents} else 0 end), 0)`,
    netCents: sql<number>`coalesce(sum(case when ${activityContributions}
      then ${transactions.planAmountCents} else 0 end), 0)`,
    uncategorizedCount: sql<number>`coalesce(sum(case when ${uncategorisedPredicate()}
      then 1 else 0 end), 0)`,
  }).from(transactions).where(and(...conditions)).groupBy(transactions.date).orderBy(transactions.date).all();
  const total = (pick: (day: typeof days[number]) => number) => safeTotal(days.reduce((sum, day) => sum + pick(day), 0));
  const netCents = total((day) => day.netCents);
  const startDay = salaryDay(db);
  const monthKey = (date: string) => monthContaining(date, startDay);
  const monthDates = (key: string) => {
    const { startDate, endDate } = monthWindow(key, startDay);
    return { startDate, endDate };
  };
  const groupNets = raw.filterGrouping === "none" ? []
    : raw.filterGrouping === "year" ? rollUp(days, (date) => date.slice(0, 4), (key) => ({ startDate: `${key}-01-01`, endDate: `${key}-12-31` }))
      : raw.filterGrouping === "month" ? rollUp(days, monthKey, monthDates)
        : rollUp(days, (date) => date, (key) => ({ startDate: key, endDate: key }));
  const monthNets = raw.filterGrouping === "month" ? groupNets : rollUp(days, monthKey, monthDates);

  return {
    inflowCents: total((day) => day.inflowCents),
    outflowCents: total((day) => day.outflowCents),
    groupNets, monthNets,
    netCents,
    metricCents: raw.metric ? safeTotal(raw.metric === "income" || raw.metric === "refunds" ? netCents : -netCents) : null,
    entryCount: days.reduce((sum, day) => sum + day.entryCount, 0),
    uncategorizedCount: days.reduce((sum, day) => sum + day.uncategorizedCount, 0),
  };
}
