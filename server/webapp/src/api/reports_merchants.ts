import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

/** Mirrors `GET /api/v1/reports/merchants`. The top rows plus `otherMerchants`
 * minus `netCredits` equal `spendingCents`; shares are of `merchantSpendingCents`. */
export interface MerchantsReport {
  startDate: string;
  endDate: string;
  spendingCents: number;
  merchantSpendingCents: number;
  merchants: Array<{ payeeName: string | null; spendingCents: number; count: number; share: number; isNew: boolean }>;
  otherMerchants: { spendingCents: number; count: number; payeeCount: number; newPayeeCount: number; share: number };
  netCredits: Array<{ payeeName: string | null; creditCents: number; count: number; isNew: boolean }>;
}

export function useMerchantsReport(startDate: string, endDate: string) {
  return useQuery({
    // Ledger mutations invalidate ["summary"], so report reads live under it.
    queryKey: ["summary", "reports", "merchants", startDate, endDate],
    queryFn: () => api.get<MerchantsReport>(
      `/api/v1/reports/merchants?${new URLSearchParams({ startDate, endDate })}`,
    ),
  });
}
