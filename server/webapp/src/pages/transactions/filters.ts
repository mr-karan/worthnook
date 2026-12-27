// Display and URL state only: the server selects rows and computes totals.

import type { RegisterTotals } from "@/api/transactions";
import { iso, type DateRange } from "@/lib/dates";
import type { Category, CategoryGroup, Transaction } from "@/lib/types";

export type RangeKey = "month" | "last-month" | "3m" | "year" | "all" | "custom";
export type MoneyFlow = "all" | "in" | "out" | "spend";
export type TransactionStatus = "cleared" | "uncleared";
export type TransactionType = "standard" | "transfer";

export const TRANSACTION_TYPES: TransactionType[] = ["standard", "transfer"];

export const STATUS_LABELS: Record<TransactionStatus, string> = {
  uncleared: "Uncleared",
  cleared: "Cleared",
};
export const TYPE_LABELS: Record<TransactionType, string> = {
  standard: "Standard",
  transfer: "Transfer",
};
export const MONEY_FLOW_LABELS: Record<MoneyFlow, string> = {
  all: "All money",
  spend: "Spending",
  in: "Money in",
  out: "Money out",
};
export const STATUS_ORDER: TransactionStatus[] = ["uncleared", "cleared"];
export const MONEY_FLOW_ORDER: MoneyFlow[] = ["all", "spend", "in", "out"];

export const RANGE_OPTIONS: { key: RangeKey; label: string }[] = [
  { key: "month", label: "This month" },
  { key: "last-month", label: "Last month" },
  { key: "3m", label: "Last 3 months" },
  { key: "year", label: "This year" },
  { key: "all", label: "All time" },
  { key: "custom", label: "Custom" },
];

export function isRangeKey(v: string | null): v is RangeKey {
  return RANGE_OPTIONS.some((option) => option.key === v);
}

/** The range's own dates, without the ends that only stand for "all time". */
export function rangeEnds({ startDate, endDate }: DateRange): { startDate?: string; endDate?: string } {
  return {
    ...(startDate > ALL_TIME_RANGE.startDate && { startDate }),
    ...(endDate < ALL_TIME_RANGE.endDate && { endDate }),
  };
}

/** Real dates, because every server register fetch validates a closed [startDate, endDate] interval. */
export const ALL_TIME_RANGE: DateRange = { startDate: "1900-01-01", endDate: "9999-12-31" };

/** Inclusive; a custom range may be open at one end, and without either date is this month. */
export function rangeToDates(
  key: RangeKey,
  customStart: string,
  customEnd: string,
  now = new Date(),
  currentMonth?: DateRange,
  previousMonth?: DateRange,
  threeMonthStart?: string,
): DateRange {
  if (key === "month" || (key === "custom" && !customStart && !customEnd)) return currentMonth ?? ALL_TIME_RANGE;
  if (key === "last-month") return previousMonth ?? ALL_TIME_RANGE;
  if (key === "3m") return threeMonthStart ? { startDate: threeMonthStart, endDate: iso(now) } : ALL_TIME_RANGE;
  if (key === "custom") return { startDate: customStart || ALL_TIME_RANGE.startDate, endDate: customEnd || ALL_TIME_RANGE.endDate };
  if (key === "all") return ALL_TIME_RANGE;
  return { startDate: iso(new Date(now.getFullYear(), 0, 1)), endDate: iso(now) };
}

export interface RangeScope {
  label: string;
  detail: string;
  unbounded: boolean;
}

export function activeRangeScope(key: RangeKey, range: DateRange): RangeScope {
  const label = RANGE_OPTIONS.find((option) => option.key === key)?.label ?? "This month";
  if (key === "all") return { label, detail: "every transaction", unbounded: true };
  const { startDate, endDate } = rangeEnds(range);
  return { label, detail: startDate && endDate ? `${startDate} → ${endDate}` : startDate ? `from ${startDate}` : `until ${endDate}`, unbounded: false };
}

export interface CatGroup {
  group: string;
  categories: { id: string; name: string }[];
}

function uniqueNonBlank(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/** Unknown or empty values fall back to defaults, so a malformed or old link still opens. */
export function parseRegisterUrlFilters(params: URLSearchParams): {
  accountIds: string[];
  categoryIds: string[];
  exceptCategoryIds: string[];
  payeeNames: string[];
  tags: string[];
  exceptTags: string[];
  statuses: TransactionStatus[];
  types: TransactionType[];
  searchInput: string;
} {
  const accountIds = uniqueNonBlank(params.getAll("accounts").flatMap((value) => value.split(",")));
  return {
    accountIds,
    categoryIds: uniqueNonBlank(params.getAll("category")),
    exceptCategoryIds: uniqueNonBlank(params.getAll("except")),
    payeeNames: uniqueNonBlank(params.getAll("payee")),
    tags: uniqueNonBlank(params.getAll("tag")),
    exceptTags: uniqueNonBlank(params.getAll("exceptTag")),
    statuses: uniqueNonBlank(params.getAll("status")).filter((value): value is TransactionStatus => STATUS_ORDER.includes(value as TransactionStatus)),
    types: uniqueNonBlank(params.getAll("type")).filter((value): value is TransactionType => TRANSACTION_TYPES.includes(value as TransactionType)),
    searchInput: params.get("q") ?? "",
  };
}

/** The server's per-card payment envelopes live in this group; they are not spending categories. */
const CARD_PAYMENT_GROUP_NAME = "Credit card payments";

export function isCardPaymentGroup(groupName: string | null | undefined): boolean {
  return groupName === CARD_PAYMENT_GROUP_NAME;
}

export function buildCategoryGroups(categories: Category[], groups: CategoryGroup[]): CatGroup[] {
  const byId = new Map<string, CatGroup>();
  for (const g of groups) byId.set(g.id, { group: g.name, categories: [] });
  const other: CatGroup = { group: "Other", categories: [] };
  for (const c of categories) {
    const bucket = (c.groupId && byId.get(c.groupId)) || other;
    bucket.categories.push({ id: c.id, name: c.name });
  }
  return [...byId.values(), other].filter((b) => b.categories.length > 0 && !isCardPaymentGroup(b.group));
}

/** The server's net for one day of the filtered window. */
export interface DayNet {
  key: string;
  netCents: number;
}

export interface DateGroup {
  date: string;
  rows: Transaction[];
  netCents: number | null;
}

/** Newest day first; each day's net comes from the server. */
export function groupByDate(rows: Transaction[], dayNets: DayNet[] = []): DateGroup[] {
  const nets = new Map(dayNets.map(({ key, netCents }) => [key, netCents]));
  const map = new Map<string, Transaction[]>();
  for (const t of rows) {
    const bucket = map.get(t.date);
    if (bucket) bucket.push(t);
    else map.set(t.date, [t]);
  }
  return [...map.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, groupRows]) => ({ date, rows: groupRows, netCents: nets.get(date) ?? null }));
}

export type RegisterBlock =
  | { kind: "year" | "month"; key: string; netCents: number | null }
  | { kind: "day"; group: DateGroup };

/** Year rows use the calendar year; a year's net sums the server's day nets and is null when they are absent or miss a listed day. */
export function registerBlocks(groups: DateGroup[], monthNets?: RegisterTotals["monthNets"], dayNets?: DayNet[]): RegisterBlock[] {
  const bucket = (date: string) => monthNets?.find((net) => net.startDate <= date && date <= net.endDate);
  const showMonths = new Set(groups.map((group) => bucket(group.date)?.key).filter(Boolean)).size > 1;
  const showYears = new Set(groups.map((group) => group.date.slice(0, 4))).size > 1;
  const yearNet = (year: string): number | null => {
    if (!dayNets) return null;
    const nets = dayNets.filter(({ key }) => key.startsWith(year));
    const listed = new Set(nets.map(({ key }) => key));
    if (groups.some((group) => group.date.startsWith(year) && !listed.has(group.date))) return null;
    return nets.reduce((sum, { netCents }) => sum + netCents, 0);
  };
  const blocks: RegisterBlock[] = [];
  let year = "";
  let month = "";
  for (const group of groups) {
    if (showYears && group.date.slice(0, 4) !== year) {
      year = group.date.slice(0, 4);
      blocks.push({ kind: "year", key: year, netCents: yearNet(year) });
    }
    const net = bucket(group.date);
    if (net && showMonths && net.key !== month) {
      month = net.key;
      blocks.push({ kind: "month", key: month, netCents: net.netCents });
    }
    blocks.push({ kind: "day", group });
  }
  return blocks;
}

const monthFormat = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
const registerFormats = new Map<string, Intl.DateTimeFormat>();

export function monthHeaderLabel(value: string): string {
  const [year, month] = value.split("-").map(Number);
  return monthFormat.format(new Date(year, month - 1, 1));
}

export function formatRegisterDate(dateStr: string, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  const key = JSON.stringify(options);
  let format = registerFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(undefined, options);
    registerFormats.set(key, format);
  }
  return format.format(new Date(year, month - 1, day));
}
