import { queryOptions, useQuery } from "@tanstack/react-query";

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
    grossCents: number; refundsCents: number; spendingCents: number; incomeCents: number; investingCents: number;
    unclassifiedInflowCents: number; transfersCents: number; repaymentsCents: number;
  };
  categories: Array<{ categoryId: string | null; name: string; cents: number }>;
  otherCategoryCents: number;
  recentActivity: Transaction[];
}

export const overviewQuery = (asOf?: string) =>
  queryOptions({
    queryKey: [LEDGER, "overview", asOf ?? "today"],
    queryFn: ({ signal }) => api.get<OverviewResponse>(`/api/v1/overview${asOf ? `?${new URLSearchParams({ asOf })}` : ""}`, signal),
  });

export const useOverview = (asOf?: string) => useQuery(overviewQuery(asOf));
