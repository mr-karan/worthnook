import type { ReportFilters } from "@/api/savedReports";
import { formatOpenRange } from "@/pages/overview/periodDates";

type Narrow = {
  startDate?: string; endDate?: string;
  /** Null is spending without a category. */
  categoryId?: string | null;
  payeeName?: string;
  transaction?: string;
  metric?: "spending" | "refunds";
  /** Opens Activity to change this report. */
  report?: string;
};

/** Activity with a report's filters, or with one figure's share of them. */
export function reportActivityUrl(filters: ReportFilters, { metric, report, transaction, categoryId, payeeName, ...dates }: Narrow = {}): string {
  const later = (a?: string, b?: string) => (a && b ? (a > b ? a : b) : a ?? b);
  const earlier = (a?: string, b?: string) => (a && b ? (a < b ? a : b) : a ?? b);
  // A month at the edge of the report reaches past its dates.
  const start = later(filters.startDate, dates.startDate), end = earlier(filters.endDate, dates.endDate);
  const params = new URLSearchParams({ range: start || end ? "custom" : "all" });
  if (start) params.set("start", start);
  if (end) params.set("end", end);
  if (filters.accountId) params.set("accounts", filters.accountId.join(","));
  for (const id of categoryId ? [categoryId] : categoryId === null ? [] : filters.categoryId ?? []) params.append("category", id);
  if (filters.uncategorised || categoryId === null) params.set("uncat", "1");
  for (const id of filters.excludeCategoryId ?? []) params.append("except", id);
  for (const name of payeeName ? [payeeName] : filters.filterPayee ?? []) params.append("payee", name);
  for (const name of filters.tag ?? []) params.append("tag", name);
  for (const name of filters.excludeTag ?? []) params.append("exceptTag", name);
  for (const id of filters.createdBy ?? []) params.append("by", id);
  if (filters.query) params.set("q", filters.query);
  if (metric) params.set("metric", metric);
  if (transaction) params.set("transaction", transaction);
  if (report) params.set("report", report);
  return `/transactions?${params}`;
}

/** The filters in words, without the period. `most` shortens a long list of names. */
export function describeFilters(filters: ReportFilters, accountName: (id: string) => string, categoryName: (id: string) => string, personName: (id: string) => string, most = Infinity): string[] {
  const list = (label: string, values: string[] | undefined) => {
    if (!values) return [];
    const more = values.length - most;
    return [`${label}: ${values.slice(0, most).join(", ")}${more > 0 ? ` and ${more} more` : ""}`];
  };
  return [
    ...list("Account", filters.accountId?.map(accountName)),
    ...list("Category", filters.categoryId?.map(categoryName)),
    ...list("Except", filters.excludeCategoryId?.map(categoryName)),
    ...list("Payee", filters.filterPayee),
    ...list("Tag", filters.tag),
    ...list("Except tag", filters.excludeTag),
    ...list("Logged by", filters.createdBy?.map(personName)),
    ...(filters.uncategorised ? ["Uncategorised"] : []),
    ...(filters.query ? [`Text: ${filters.query}`] : []),
  ];
}

export const describePeriod = ({ startDate, endDate }: Pick<ReportFilters, "startDate" | "endDate">) => formatOpenRange(startDate, endDate);
