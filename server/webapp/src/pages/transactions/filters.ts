// Display and URL state only: the server selects rows and computes totals.

import type { DateRange } from "@/lib/dates";
import type { RegisterTotals } from "@/api/transactions";
import { iso } from "@/lib/dates";
import type { Category, CategoryGroup, Transaction } from "@/lib/types";


export type RangeKey = "month" | "last-month" | "3m" | "year" | "all" | "custom";
export type MoneyFlow = "all" | "in" | "out" | "spend";
export type TransactionStatus = "cleared" | "uncleared" | "reconciled";
export type TransactionType = "standard" | "transfer" | "reconciliation";

const TRANSACTION_STATUSES: TransactionStatus[] = ["cleared", "uncleared", "reconciled"];
export const TRANSACTION_TYPES: TransactionType[] = ["standard", "transfer", "reconciliation"];

/** One label map per criterion, shared by the Filters surface and its chip so
 *  both say the same words. */
export const STATUS_LABELS: Record<TransactionStatus, string> = {
  uncleared: "Uncleared",
  cleared: "Cleared",
  reconciled: "Reconciled (locked)",
};
export const TYPE_LABELS: Record<TransactionType, string> = {
  standard: "Standard",
  transfer: "Transfer",
  reconciliation: "Reconciliation adjustment",
};
export const MONEY_FLOW_LABELS: Record<MoneyFlow, string> = {
  all: "All money",
  spend: "Spending",
  in: "Money in",
  out: "Money out",
};
/** Offered in the order a reader works through them, not enum order. */
export const STATUS_ORDER: TransactionStatus[] = ["uncleared", "cleared", "reconciled"];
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
  return v === "month" || v === "last-month" || v === "3m" || v === "year" || v === "all" || v === "custom";
}

/** The unbounded register window. Its bounds are real dates because every
 * server register fetch validates a closed [startDate, endDate] interval. */
export const ALL_TIME_RANGE: DateRange = { startDate: "1900-01-01", endDate: "9999-12-31" };

/** Inclusive [startDate, endDate]. A custom range missing an endpoint falls
 *  back to this month. */
export function rangeToDates(
  key: RangeKey,
  customStart: string,
  customEnd: string,
  now = new Date(),
  currentMonth?: DateRange,
  previousMonth?: DateRange,
  threeMonthStart?: string,
): DateRange {
  if (key === "month" || (key === "custom" && (!customStart || !customEnd))) return currentMonth ?? ALL_TIME_RANGE;
  if (key === "last-month") return previousMonth ?? ALL_TIME_RANGE;
  if (key === "3m") return threeMonthStart ? { startDate: threeMonthStart, endDate: iso(now) } : ALL_TIME_RANGE;
  if (key === "custom" && customStart && customEnd) {
    return { startDate: customStart, endDate: customEnd };
  }
  if (key === "all") return ALL_TIME_RANGE;
  return { startDate: iso(new Date(now.getFullYear(), 0, 1)), endDate: iso(now) };
}

export interface RangeScope {
  /** The named period, exactly as the Period control shows it. */
  label: string;
  /** The window it actually resolves to, or a plain word when it is unbounded. */
  detail: string;
  /** True when the window already covers the whole ledger. */
  unbounded: boolean;
}

/** `detail` is the RESOLVED window, so a half-filled custom range states the
 *  dates actually searched. */
export function activeRangeScope(key: RangeKey, range: DateRange): RangeScope {
  const label = RANGE_OPTIONS.find((option) => option.key === key)?.label ?? "This month";
  if (key === "all") return { label, detail: "every transaction", unbounded: true };
  return { label, detail: `${range.startDate} → ${range.endDate}`, unbounded: false };
}

export interface CatGroup {
  group: string;
  categories: { id: string; name: string }[];
}

function uniqueNonBlank(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/** Unknown or empty values fall back to defaults, so a malformed or old link
 *  (retired `group` included) still opens. */
export function parseRegisterUrlFilters(params: URLSearchParams): {
  accountIds: string[];
  categoryIds: string[];
  payeeNames: string[];
  tagIds: string[];
  statuses: TransactionStatus[];
  types: TransactionType[];
  searchInput: string;
} {
  const accountIds = uniqueNonBlank(params.getAll("accounts").flatMap((value) => value.split(",")));
  return {
    accountIds,
    categoryIds: uniqueNonBlank(params.getAll("category")),
    payeeNames: uniqueNonBlank(params.getAll("payee")),
    tagIds: uniqueNonBlank(params.getAll("tag")),
    statuses: uniqueNonBlank(params.getAll("status")).filter((value): value is TransactionStatus => TRANSACTION_STATUSES.includes(value as TransactionStatus)),
    types: uniqueNonBlank(params.getAll("type")).filter((value): value is TransactionType => TRANSACTION_TYPES.includes(value as TransactionType)),
    searchInput: params.get("q") ?? "",
  };
}


/** The server's per-card payment envelopes live in this group. They are not
 *  spending categories. */
const CARD_PAYMENT_GROUP_NAME = "Credit card payments";

export function isCardPaymentGroup(groupName: string | null | undefined): boolean {
  return groupName === CARD_PAYMENT_GROUP_NAME;
}

/** Empty buckets are dropped so the combobox never shows a bare heading. */
export function buildCategoryGroups(
  categories: Category[],
  groups: CategoryGroup[],
  options: { includeCardPaymentEnvelopes?: boolean } = {},
): CatGroup[] {
  const byId = new Map<string, CatGroup>();
  for (const g of groups) byId.set(g.id, { group: g.name, categories: [] });
  const other: CatGroup = { group: "Other", categories: [] };
  for (const c of categories) {
    const bucket = (c.groupId && byId.get(c.groupId)) || other;
    bucket.categories.push({ id: c.id, name: c.name });
  }
  return [...byId.values(), other].filter(
    (b) => b.categories.length > 0 && (options.includeCardPaymentEnvelopes || !isCardPaymentGroup(b.group)),
  );
}


export interface DisplayRow {
  txn: Transaction;
  displayCents: number;
}

/** The server's net for one day of the filtered window. */
export interface DayNet {
  key: string;
  netCents: number;
}

export interface DateGroup {
  date: string;
  rows: DisplayRow[];
  netCents: number | null;
}

/** Newest day first; each day's net comes from the server. */
export function groupByDate(rows: Transaction[], dayNets: DayNet[] = []): DateGroup[] {
  const nets = new Map(dayNets.map(({ key, netCents }) => [key, netCents]));
  const map = new Map<string, DisplayRow[]>();
  for (const t of rows) {
    const row: DisplayRow = { txn: t, displayCents: t.amountCents };
    const bucket = map.get(t.date);
    if (bucket) bucket.push(row);
    else map.set(t.date, [row]);
  }
  return [...map.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([date, groupRows]) => ({ date, rows: groupRows, netCents: nets.get(date) ?? null }));
}

/** One line of the register: a year or month row, or a day with its rows. */
export type RegisterBlock =
  | { kind: "year" | "month"; key: string; netCents: number | null }
  | { kind: "day"; group: DateGroup };

/** Year rows use the calendar year, so a configured month crossing January 1
 *  never moves a day. A year's net sums the server's whole-window day nets and
 *  is null when they are absent or miss a listed day. */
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

/** "September 2026" for a `YYYY-MM` key. */
export function monthHeaderLabel(value: string): string {
  const [year, month] = value.split("-").map(Number);
  return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1));
}

/** API dates remain ISO; this is the display-only boundary for the register. */
export function formatRegisterDate(dateStr: string, options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }): string {
  const [year, month, day] = dateStr.split("-").map(Number);
  return new Intl.DateTimeFormat(undefined, options).format(new Date(year, month - 1, day));
}
