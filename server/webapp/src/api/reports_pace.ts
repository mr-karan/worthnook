import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { OverviewResponse } from "./overview";

export interface PaceDay {
  day: number;
  date: string;
  /** Null after the selected date: those days have not happened. */
  currentCents: number | null;
  /** Null past the previous period's end, or when it holds no spending evidence. */
  previousCents: number | null;
  /** Median of the last six periods that reach this day and hold evidence. */
  medianCents: number | null;
}

export interface PaceResponse {
  period: OverviewResponse["period"];
  days: PaceDay[];
  previous: { startDate: string; endDate: string } | null;
  medianPeriodCount: number;
  latest: { day: number; spentCents: number; usualCents: number | null; deltaCents: number | null };
}

export function useSpendingPace(asOf: string | undefined, enabled = true) {
  const query = asOf ? `?${new URLSearchParams({ asOf })}` : "";
  return useQuery({
    // Ledger mutations invalidate ["summary"], so report reads live under it.
    queryKey: ["summary", "reports", "pace", asOf ?? "today"],
    enabled,
    queryFn: () => api.get<PaceResponse>(`/api/v1/reports/pace${query}`),
  });
}
