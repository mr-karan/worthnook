import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { DateRange } from "@/lib/dates";
import type { Transaction } from "@/lib/types";

import { LEDGER } from "./ledger";

export interface OverviewResponse {
  period: {
    kind: "month"; month: string; startDate: string; endDate: string; cycleEnd: string; salaryDay: number;
    today: string; isCurrent: boolean; previousAsOf: string; nextAsOf: string | null;
    comparison: { days: number; shortened: boolean; current: DateRange; previous: DateRange };
  };
  comparison: { available: true; currentSpendingCents: number; previousSpendingCents: number; deltaCents: number | null }
    | { available: false; reason: string };
  currencyCode: string;
  flows: {
    grossCents: number; refundsCents: number; spendingCents: number; incomeCents: number;
    unclassifiedInflowCents: number; transfersCents: number; repaymentsCents: number;
  };
  categories: Array<{ categoryId: string | null; name: string; cents: number }>;
  otherCategoryCents: number;
  recentActivity: Transaction[];
}

export function useOverview(asOf?: string) {
  return useQuery({
    queryKey: [LEDGER, "overview", asOf ?? "today"],
    queryFn: () => api.get<OverviewResponse>(`/api/v1/overview${asOf ? `?${new URLSearchParams({ asOf })}` : ""}`),
  });
}

export interface BreakdownCategory {
  categoryId: string | null;
  name: string;
  groupId: string | null;
  groupName: string;
  spendingCents: number;
  transactionCount: number;
  share: number | null;
}

export interface BreakdownResponse {
  grossCents: number;
  refundsCents: number;
  spendingCents: number;
  categories: BreakdownCategory[];
}

/** One household month's spending by category; it re-sums to the Overview's spending. */
export function useBreakdown(month: string | undefined) {
  return useQuery({
    queryKey: [LEDGER, "breakdown", month],
    enabled: month !== undefined,
    queryFn: () => api.get<BreakdownResponse>(`/api/v1/reports/breakdown?${new URLSearchParams({ startMonth: month!, endMonth: month! })}`),
  });
}
