import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { DateRange } from "@/lib/dates";
import type { Transaction } from "@/lib/types";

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

export function overviewPath(asOf?: string): string {
  return `/api/v1/overview${asOf ? `?${new URLSearchParams({ asOf })}` : ""}`;
}

export function useOverview(asOf?: string, enabled = true) {
  return useQuery({
    // Existing transaction and import mutations invalidate ["summary"].
    queryKey: ["summary", "overview", asOf ?? "today"],
    enabled,
    queryFn: () => api.get<OverviewResponse>(overviewPath(asOf)),
  });
}
