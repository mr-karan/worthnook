/** Filter state lives in the URL so a view can be linked. Months are household
 * months (YYYY-MM); the server turns each into its salary-day window. */

export const REPORTS = [
  { key: "breakdown", label: "Spending Breakdown" },
  { key: "trends", label: "Spending Trends" },
  { key: "net-worth", label: "Net Worth" },
  { key: "income-expense", label: "Income v Expense" },
  { key: "age-of-money", label: "Age of Money" },
] as const;
export type ReportKey = typeof REPORTS[number]["key"];

export const RANGE_PRESETS = [
  { key: "this-month", label: "This Month" },
  { key: "last-3", label: "Last 3 Months" },
  { key: "last-6", label: "Last 6 Months" },
  { key: "last-12", label: "Last 12 Months" },
  { key: "ytd", label: "Year To Date" },
  { key: "last-year", label: "Last Year" },
  { key: "all", label: "All Dates" },
  { key: "custom", label: "Custom" },
] as const;
export type RangeKey = typeof RANGE_PRESETS[number]["key"];

export type Grouping = "categories" | "groups";

export interface InsightsState {
  report: ReportKey;
  range: RangeKey;
  /** Only for a custom range. */
  from: string | null;
  to: string | null;
  categoryIds: string[];
  accountIds: string[];
  grouping: Grouping;
}

/** Which filters a report reads. Net Worth has no categories; Age of Money
 * reads cash accounts only and takes neither. */
export const REPORT_FILTERS: Record<ReportKey, { categories: boolean; accounts: boolean }> = {
  "breakdown": { categories: true, accounts: true },
  "trends": { categories: true, accounts: true },
  "net-worth": { categories: false, accounts: true },
  "income-expense": { categories: true, accounts: true },
  "age-of-money": { categories: false, accounts: false },
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DEFAULT_RANGE: RangeKey = "last-6";

function isMonth(value: string | null): value is string {
  return value !== null && MONTH.test(value);
}

function pick<T extends string>(options: readonly { key: T }[], value: string | null, fallback: T): T {
  return options.find((option) => option.key === value)?.key ?? fallback;
}

export function readState(params: URLSearchParams): InsightsState {
  const from = params.get("from");
  const to = params.get("to");
  let range = pick(RANGE_PRESETS, params.get("range"), DEFAULT_RANGE);
  const customValid = isMonth(from) && isMonth(to) && from <= to;
  if (range === "custom" && !customValid) range = DEFAULT_RANGE;
  return {
    report: pick(REPORTS, params.get("report"), "breakdown"),
    range,
    from: range === "custom" ? from : null,
    to: range === "custom" ? to : null,
    categoryIds: params.getAll("categoryId").filter(Boolean),
    accountIds: params.getAll("accountId").filter(Boolean),
    grouping: params.get("by") === "groups" ? "groups" : "categories",
  };
}

/** Leaves unrelated keys alone and keeps defaults out of the URL. */
export function writeState(params: URLSearchParams, state: InsightsState): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const key of ["report", "range", "from", "to", "categoryId", "accountId", "by"]) next.delete(key);
  if (state.report !== "breakdown") next.set("report", state.report);
  if (state.range !== DEFAULT_RANGE) next.set("range", state.range);
  if (state.range === "custom" && state.from && state.to) {
    next.set("from", state.from);
    next.set("to", state.to);
  }
  for (const id of state.categoryIds) next.append("categoryId", id);
  for (const id of state.accountIds) next.append("accountId", id);
  if (state.grouping === "groups") next.set("by", "groups");
  return next;
}

export function addMonths(month: string, delta: number): string {
  const [year = 1970, number = 1] = month.split("-").map(Number);
  const index = year * 12 + (number - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function monthsBetween(from: string, to: string): number {
  const [fromYear = 0, fromNumber = 0] = from.split("-").map(Number);
  const [toYear = 0, toNumber = 0] = to.split("-").map(Number);
  return (toYear * 12 + toNumber) - (fromYear * 12 + fromNumber);
}

/** All Dates has no start: the server reads from the first recorded month. */
export function resolveMonths(state: InsightsState, currentMonth: string): { startMonth?: string; endMonth: string } {
  const year = Number(currentMonth.slice(0, 4));
  switch (state.range) {
    case "this-month": return { startMonth: currentMonth, endMonth: currentMonth };
    case "last-3": return { startMonth: addMonths(currentMonth, -2), endMonth: currentMonth };
    case "last-6": return { startMonth: addMonths(currentMonth, -5), endMonth: currentMonth };
    case "last-12": return { startMonth: addMonths(currentMonth, -11), endMonth: currentMonth };
    case "ytd": return { startMonth: `${year}-01`, endMonth: currentMonth };
    case "last-year": return { startMonth: `${year - 1}-01`, endMonth: `${year - 1}-12` };
    case "all": return { endMonth: currentMonth };
    case "custom": return { startMonth: state.from ?? currentMonth, endMonth: state.to ?? currentMonth };
  }
}

/** Null for All Dates or past the current month. */
export function stepRange(state: InsightsState, currentMonth: string, direction: -1 | 1): InsightsState | null {
  const { startMonth, endMonth } = resolveMonths(state, currentMonth);
  if (startMonth === undefined) return null;
  const length = monthsBetween(startMonth, endMonth) + 1;
  const to = addMonths(endMonth, direction * length);
  if (direction === 1 && endMonth >= currentMonth) return null;
  return { ...state, range: "custom", from: addMonths(startMonth, direction * length), to };
}

const MONTH_FORMAT = new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
const SHORT_MONTH_FORMAT = new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: "UTC" });

/** "Jul 2026" */
export function monthLabel(month: string): string {
  return MONTH_FORMAT.format(new Date(`${month}-01T00:00:00Z`));
}

/** "Jul", with the year when the range spans more than one. */
export function monthTick(month: string, withYear: boolean): string {
  return withYear ? monthLabel(month) : SHORT_MONTH_FORMAT.format(new Date(`${month}-01T00:00:00Z`));
}

/** "Jul 2026 to Oct 2026", or one month alone. */
export function rangeLabel(startMonth: string, endMonth: string): string {
  return startMonth === endMonth ? monthLabel(startMonth) : `${monthLabel(startMonth)} to ${monthLabel(endMonth)}`;
}
