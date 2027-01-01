import { monthContaining, monthWindow } from "../month.ts";
import { readSettings, salaryDay } from "../ledger/settings.ts";
import { isOrdinaryFlow } from "./predicates.ts";
import {
  and,
  asc,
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
import { categories, transactions } from "../db/schema.ts";
import { DomainError } from "../errors.ts";
import type { DbOrTx } from "../repos/command.ts";
import { periodFlowsByAccount } from "../repos/overview.ts";
import { addDays, addMonths, dayDiff, isValidYmd } from "../time.ts";
import { ACTIVITY_METRICS, activityBucket, activityMetricPredicate, type ActivityMetric } from "./activity_metrics.ts";
import { hasTag, tagSpelling } from "./tags.ts";

/** Money out with no category. Income needs none: a spending category would make it a refund. */
export function uncategorisedPredicate(): SQL {
  return and(isNull(transactions.categoryId), isOrdinaryFlow(), lte(transactions.amountCents, 0))!;
}

/** A search for 450, 1,250.50 or "₹450" also finds entries of that amount, in or out. */
function searchedAmount(query: string, minorDigits: number): number | null {
  const match = /^-?\s*(?:\p{Sc}|\p{L}{1,3}\.?|\p{L}{0,3}\p{Sc})?\s*(\d[\d,]*)(?:\.(\d+))?$/u.exec(query.trim());
  const fraction = match?.[2] ?? "";
  if (!match || fraction.length > minorDigits) return null;
  const minor = Number(match[1]!.replaceAll(",", "") + fraction.padEnd(minorDigits, "0"));
  return Number.isSafeInteger(minor) ? minor : null;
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
  totals?: "register" | "accounts" | "spending";
  filterPayeeNames?: string[];
  filterStatuses?: string[];
  createdBy?: string[];
  filterTypes?: string[];
  filterFlow?: string;
  filterGrouping?: string;
  excludeCategoryIds?: string[];
  tags?: string[];
  excludeTags?: string[];
  excludeUncategorised?: string;
  minAmountCents?: string;
  maxAmountCents?: string;
  uncategorised?: string;
  cursor?: string;
  limit?: string;
};

export type TransactionSearchResult = {
  transactions: Array<typeof transactions.$inferSelect>;
  nextCursor: string | null;
  totals?: RegisterTotals | AccountActivity[] | SpendingTotals;
};

export type RegisterTotals = {
  inflowCents: number;
  outflowCents: number;
  netCents: number;
  metricCents: number | null;
  incomeCents: number;
  investingCents: number;
  spendingCents: number;
  refundsCents: number;
  incomeAfterSpendingCents: number;
  entryCount: number;
  uncategorizedCount: number;
  groupNets: Array<{ key: string; netCents: number; startDate: string; endDate: string }>;
  monthNets: Array<{ key: string; netCents: number; startDate: string; endDate: string }>;
};

interface SpendingPart { spendingCents: number; count: number }

/** Purchases less refunds. Every list adds up to `spendingCents`, and so do the matching transactions. */
export type SpendingTotals = SpendingPart & {
  refundsCents: number;
  /** The first and last matching transaction, null when there is none. */
  startDate: string | null;
  endDate: string | null;
  categories: Array<SpendingPart & { categoryId: string | null; name: string }>;
  payees: Array<SpendingPart & { payeeName: string | null }>;
  /** Days for up to 31 days, otherwise budget months. Oldest first, with the empty ones between. */
  periods: Array<SpendingPart & { startDate: string; endDate: string }>;
  largest: Array<typeof transactions.$inferSelect>;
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

/** The rows a search lists on all its pages. Every write that takes a search's filters must use these conditions too. */
export function searchConditions(db: DbOrTx, raw: TransactionSearchParams): SQL[] {
  const startDate = parseDate(raw.startDate, "startDate");
  const endDate = parseDate(raw.endDate, "endDate");
  const minAmountCents = parseInteger(raw.minAmountCents, "minAmountCents");
  const maxAmountCents = parseInteger(raw.maxAmountCents, "maxAmountCents");
  if (raw.metric !== undefined && !ACTIVITY_METRICS.includes(raw.metric as ActivityMetric)) {
    throw new TransactionSearchValidationError("metric is not a supported Activity metric");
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
  if (raw.totals && raw.totals !== "spending" && (!startDate || !endDate)) {
    throw new TransactionSearchValidationError("totals require startDate and endDate");
  }
  // The rows must be the ones the totals add up, so this kind of totals brings its own metric.
  if (raw.totals === "spending" && raw.metric && raw.metric !== "spending") {
    throw new TransactionSearchValidationError("spending totals cannot use another metric");
  }
  const metric = (raw.totals === "spending" ? "spending" : raw.metric) as ActivityMetric | undefined;
  for (const status of raw.filterStatuses ?? []) {
    if (!["cleared", "uncleared"].includes(status))
      throw new TransactionSearchValidationError("invalid filter status");
  }
  for (const type of raw.filterTypes ?? []) {
    if (!["standard", "transfer"].includes(type))
      throw new TransactionSearchValidationError("invalid filter type");
  }
  if (raw.filterFlow && !["all", "in", "out", "spend"].includes(raw.filterFlow))
    throw new TransactionSearchValidationError("invalid filter flow");
  if (raw.filterGrouping && !["date", "month", "year", "none"].includes(raw.filterGrouping))
    throw new TransactionSearchValidationError("invalid filter grouping");

  const conditions: SQL[] = [];
  if (metric) conditions.push(activityMetricPredicate(metric));
  if (raw.query !== undefined && raw.query.length > 0) {
    const pattern = `%${escapeLike(raw.query.normalize("NFC").toLocaleLowerCase("en-US"))}%`;
    const text: SQL = sql`lower(coalesce(${transactions.payeeName}, '') || ' ' || coalesce(${transactions.notes}, '')) like ${pattern} escape ${"\\"}`;
    const amount = searchedAmount(raw.query, readSettings(db).minorDigits);
    conditions.push(amount === null ? text : or(text, sql`abs(${transactions.amountCents}) = ${amount}`)!);
  }
  if (startDate) conditions.push(gte(transactions.date, startDate));
  if (endDate) conditions.push(lte(transactions.date, endDate));
  if (raw.accountIds?.length) conditions.push(inArray(transactions.accountId, raw.accountIds));
  if (raw.categoryIds?.length) conditions.push(inArray(transactions.categoryId, raw.categoryIds));
  if (raw.tags?.length || raw.excludeTags?.length) {
    const { spell } = tagSpelling(db);
    if (raw.tags?.length) conditions.push(hasTag(raw.tags.map(spell)));
    if (raw.excludeTags?.length) conditions.push(sql`NOT ${hasTag(raw.excludeTags.map(spell))}`);
  }
  if (raw.uncategorised === "true") conditions.push(uncategorisedPredicate());
  if (minAmountCents !== undefined)
    conditions.push(gte(transactions.amountCents, minAmountCents));
  if (maxAmountCents !== undefined)
    conditions.push(lte(transactions.amountCents, maxAmountCents));
  conditions.push(...registerFilterConditions(raw));
  return conditions;
}

/** Fetches one extra row to tell a full final page from one with a successor. */
export function searchTransactions(
  db: Db,
  raw: TransactionSearchParams,
): TransactionSearchResult {
  const limit = parseLimit(raw.limit);
  const cursor = decodeCursor(raw.cursor);
  const conditions = searchConditions(db, raw);
  const totals = raw.totals === "register"
    ? registerTotals(db, conditions, raw)
    : raw.totals === "accounts"
      ? accountActivity(db, raw.startDate!, raw.endDate!)
      : raw.totals === "spending"
        ? spendingTotals(db, conditions)
        : undefined;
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

const LARGEST = 10;
const MAX_DAYS = 31;

function spendingTotals(db: Db, conditions: SQL[]): SpendingTotals {
  const where = and(...conditions);
  const rows = db.select({ date: transactions.date, categoryId: transactions.categoryId, payeeName: transactions.payeeName, cents: transactions.amountCents })
    .from(transactions).where(where).values() as [string, string | null, string | null, number][];
  const total: SpendingPart = { spendingCents: 0, count: 0 };
  let refundsCents = 0;
  const byDate = new Map<string, SpendingPart>();
  const byCategory = new Map<string | null, SpendingPart>();
  const byPayee = new Map<string | null, SpendingPart>();
  const add = (part: SpendingPart, cents: number) => { part.spendingCents = safeTotal(part.spendingCents + cents); part.count += 1; };
  const addTo = <K>(parts: Map<K, SpendingPart>, key: K, cents: number) => {
    let part = parts.get(key);
    if (!part) parts.set(key, part = { spendingCents: 0, count: 0 });
    add(part, cents);
  };
  for (const [date, categoryId, payeeName, cents] of rows) {
    add(total, -cents);
    if (cents > 0) refundsCents += cents;
    addTo(byDate, date, -cents);
    addTo(byCategory, categoryId, -cents);
    addTo(byPayee, payeeName, -cents);
  }
  const dates = [...byDate.keys()].sort();
  const startDate = dates[0] ?? null;
  const endDate = dates.at(-1) ?? null;
  const names = new Map(db.select({ id: categories.id, name: categories.name }).from(categories).all().map(({ id, name }) => [id, name]));
  const largestFirst = <T extends SpendingPart>(parts: T[]) => parts.sort((a, b) => b.spendingCents - a.spendingCents || b.count - a.count);
  return {
    ...total,
    refundsCents: safeTotal(refundsCents),
    startDate,
    endDate,
    categories: largestFirst([...byCategory].map(([categoryId, part]) => ({ categoryId, name: categoryId === null ? "Uncategorised" : names.get(categoryId) ?? categoryId, ...part }))),
    payees: largestFirst([...byPayee].map(([payeeName, part]) => ({ payeeName, ...part }))),
    periods: startDate === null || endDate === null ? [] : spendingPeriods(startDate, endDate, byDate, salaryDay(db)),
    largest: db.select().from(transactions).where(and(where, lt(transactions.amountCents, 0)))
      .orderBy(asc(transactions.amountCents), desc(transactions.date), desc(transactions.id)).limit(LARGEST).all(),
  };
}

function spendingPeriods(startDate: string, endDate: string, byDate: Map<string, SpendingPart>, startDay: number): SpendingTotals["periods"] {
  const days = dayDiff(endDate, startDate) + 1;
  if (days <= MAX_DAYS) {
    return Array.from({ length: days }, (_, i) => addDays(startDate, i))
      .map((date) => ({ startDate: date, endDate: date, ...byDate.get(date) ?? { spendingCents: 0, count: 0 } }));
  }
  const months = new Map<string, SpendingTotals["periods"][number]>();
  const last = monthContaining(endDate, startDay);
  for (let month = monthContaining(startDate, startDay); month <= last; month = addMonths(month, 1)) {
    const window = monthWindow(month, startDay);
    months.set(month, { startDate: window.startDate, endDate: window.endDate, spendingCents: 0, count: 0 });
  }
  for (const [date, part] of byDate) {
    const month = months.get(monthContaining(date, startDay))!;
    month.spendingCents = safeTotal(month.spendingCents + part.spendingCents);
    month.count += part.count;
  }
  return [...months.values()];
}

function registerFilterConditions(raw: TransactionSearchParams): SQL[] {
  const conditions: SQL[] = [];
  if (raw.filterPayeeNames?.length) conditions.push(inArray(transactions.payeeName, raw.filterPayeeNames));
  if (raw.createdBy?.length) conditions.push(inArray(transactions.createdByUserId, raw.createdBy));
  if (raw.filterStatuses?.length) {
    const status = raw.filterStatuses.map((value) => eq(transactions.cleared, value === "cleared"));
    conditions.push(or(...status)!);
  }
  if (raw.filterTypes?.length) {
    const types = raw.filterTypes.map((value) => value === "transfer" ? isNotNull(transactions.transferGroupId) : isOrdinaryFlow());
    conditions.push(or(...types)!);
  }
  if (raw.filterFlow === "in") conditions.push(sql`${transactions.amountCents} > 0`);
  if (raw.filterFlow === "out") conditions.push(sql`${transactions.amountCents} < 0`);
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
function registerTotals(db: Db, conditions: SQL[], raw: TransactionSearchParams): RegisterTotals {
  // Use the same row predicates as metric drill-downs, before applying any cursor.
  const metricSum = (metric: ActivityMetric) =>
    sql<number>`coalesce(sum(${transactions.amountCents}) filter (where ${activityMetricPredicate(metric)}), 0)`;
  const days = db.select({
    date: transactions.date,
    incomeCents: metricSum("income"),
    investingCents: sql<number>`-${metricSum("investing")}`,
    spendingCents: sql<number>`-${metricSum("spending")}`,
    refundsCents: metricSum("refunds"),
    entryCount: sql<number>`count(*)`,
    inflowCents: sql<number>`coalesce(sum(case when ${transactions.amountCents} > 0 then ${transactions.amountCents} else 0 end), 0)`,
    outflowCents: sql<number>`coalesce(sum(case when ${transactions.amountCents} < 0 then ${transactions.amountCents} else 0 end), 0)`,
    netCents: sql<number>`coalesce(sum(${transactions.amountCents}), 0)`,
    uncategorizedCount: sql<number>`coalesce(sum(case when ${uncategorisedPredicate()}
      then 1 else 0 end), 0)`,
  }).from(transactions).where(and(...conditions)).groupBy(transactions.date).orderBy(transactions.date).all();
  const total = (pick: (day: typeof days[number]) => number) => safeTotal(days.reduce((sum, day) => sum + pick(day), 0));
  const netCents = total((day) => day.netCents);
  const incomeCents = total((day) => day.incomeCents);
  const spendingCents = total((day) => day.spendingCents);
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
    incomeCents, spendingCents, investingCents: total(day => day.investingCents),
    refundsCents: total((day) => day.refundsCents),
    incomeAfterSpendingCents: safeTotal(incomeCents - spendingCents),
    groupNets, monthNets,
    netCents,
    metricCents: raw.metric ? safeTotal(raw.metric === "income" || raw.metric === "refunds" ? netCents : -netCents) : null,
    entryCount: days.reduce((sum, day) => sum + day.entryCount, 0),
    uncategorizedCount: days.reduce((sum, day) => sum + day.uncategorizedCount, 0),
  };
}
