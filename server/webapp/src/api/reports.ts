import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

export interface ReportPeriodResponse {
  startDate: string;
  endDate: string;
  grossCents: number;
  refundsCents: number;
  spendingCents: number;
  incomeCents: number;
  netCents: number;
  days: Array<{ date: string; spendingCents: number; count: number }>;
  categories: Array<{ categoryId: string | null; name: string; spendingCents: number; count: number }>;
  payees: Array<{ payeeName: string | null; spendingCents: number; count: number }>;
}

export function useReportPeriod(startDate: string, endDate: string) {
  return useQuery({
    // Ledger mutations invalidate ["summary"], so report reads live under it.
    queryKey: ["summary", "reports", "period", startDate, endDate],
    queryFn: () => api.get<ReportPeriodResponse>(
      `/api/v1/reports/period?${new URLSearchParams({ startDate, endDate })}`,
    ),
  });
}
