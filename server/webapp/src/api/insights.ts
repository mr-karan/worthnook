import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

/** The five Insights reports. Every figure is the server's; the web adds up
 * nothing it would have to classify. */

export interface InsightsQuery {
  /** Omitted: from the first recorded month (All Dates). */
  startMonth?: string;
  endMonth: string;
  categoryIds: string[];
  accountIds: string[];
}

interface RangeHeader {
  startMonth: string;
  endMonth: string;
  startDate: string;
  endDate: string;
  monthCount: number;
  dayCount: number;
}

export interface MonthSpan { month: string; startDate: string; endDate: string }

interface CategoryRef { categoryId: string | null; name: string; groupId: string | null; groupName: string }

export interface BreakdownReport extends RangeHeader {
  grossCents: number;
  refundsCents: number;
  spendingCents: number;
  categories: Array<CategoryRef & { spendingCents: number; transactionCount: number; share: number | null }>;
  groups: Array<{ groupId: string | null; name: string; spendingCents: number; share: number | null }>;
  stats: {
    averageMonthlyCents: number;
    averageDailyCents: number;
    mostFrequentCategory: { categoryId: string | null; name: string; transactionCount: number } | null;
    largestOutflow: { transactionId: string; date: string; payeeName: string | null; categoryId: string | null; categoryName: string; amountCents: number } | null;
  };
}

export interface TrendsReport extends RangeHeader {
  totalCents: number;
  averageCents: number;
  categories: Array<CategoryRef & { spendingCents: number }>;
  groups: Array<{ groupId: string | null; name: string; spendingCents: number }>;
  months: Array<MonthSpan & {
    spendingCents: number;
    changeFromAverageCents: number;
    categories: Array<{ categoryId: string | null; spendingCents: number }>;
    groups: Array<{ groupId: string | null; spendingCents: number }>;
  }>;
}

export interface GridLine { cells: number[]; averageCents: number; totalCents: number }

export interface IncomeExpenseReport extends RangeHeader {
  months: MonthSpan[];
  income: { rows: Array<CategoryRef & GridLine>; totals: GridLine };
  expenses: {
    groups: Array<GridLine & { groupId: string | null; name: string; categories: Array<GridLine & { categoryId: string | null; name: string }> }>;
    totals: GridLine;
  };
  netIncome: GridLine;
}

export interface NetWorthReport extends RangeHeader {
  asOf: string;
  assetsCents: number;
  debtsCents: number;
  netCents: number;
  months: Array<{ month: string; asOf: string; assetsCents: number; debtsCents: number; netCents: number; changeCents: number }>;
}

export interface AgeOfMoneyReport extends RangeHeader {
  asOf: string;
  days: number | null;
  months: Array<{ month: string; asOf: string; days: number | null }>;
}

type Filters = "categories" | "accounts";

function search(query: InsightsQuery, filters: readonly Filters[]): string {
  const params = new URLSearchParams();
  if (query.startMonth) params.set("startMonth", query.startMonth);
  params.set("endMonth", query.endMonth);
  if (filters.includes("categories")) for (const id of query.categoryIds) params.append("categoryId", id);
  if (filters.includes("accounts")) for (const id of query.accountIds) params.append("accountId", id);
  return params.toString();
}

function useInsightsReport<T>(path: string, query: InsightsQuery, filters: readonly Filters[], enabled: boolean) {
  const qs = search(query, filters);
  return useQuery({
    // Ledger mutations invalidate ["summary"], so report reads live under it.
    queryKey: ["summary", "insights", path, qs],
    enabled,
    queryFn: () => api.get<T>(`/api/v1/reports/${path}?${qs}`),
  });
}

export const useBreakdownReport = (query: InsightsQuery, enabled = true) =>
  useInsightsReport<BreakdownReport>("breakdown", query, ["categories", "accounts"], enabled);
export const useTrendsReport = (query: InsightsQuery, enabled = true) =>
  useInsightsReport<TrendsReport>("trends", query, ["categories", "accounts"], enabled);
export const useIncomeExpenseReport = (query: InsightsQuery, enabled = true) =>
  useInsightsReport<IncomeExpenseReport>("income-expense", query, ["categories", "accounts"], enabled);
export const useNetWorthReport = (query: InsightsQuery, enabled = true) =>
  useInsightsReport<NetWorthReport>("net-worth", query, ["accounts"], enabled);
export const useAgeOfMoneyReport = (query: InsightsQuery, enabled = true) =>
  useInsightsReport<AgeOfMoneyReport>("age-of-money", query, [], enabled);
