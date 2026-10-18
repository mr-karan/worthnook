import { useQuery } from "@tanstack/react-query";

import type { Recurrence } from "@/api/recurrences";
import { api } from "@/lib/api";

/** Mirrors `GET /api/v1/reports/recurring`. Money is integer minor units. */
export interface RecurringReport {
  asOf: string;
  /** Projected schedule dates, not posted transactions. */
  upcoming: UpcomingOccurrence[];
  /** Net spending on scheduled payees per month, beside the schedules' monthly equivalent. */
  monthly: Array<{ month: string; actualCents: number; committedCents: number }>;
  flags: RecurringFlag[];
}

/** One projected schedule date over the next 30 days from `asOf`, today
 * included. Signed like a transaction: negative is money out. */
export interface UpcomingOccurrence {
  recurrenceId: string; date: string; payeeName: string | null; amountCents: number;
  accountId: string; accountName: string; categoryId: string | null; notes: string | null;
  cadence: Recurrence["cadence"]; interval: number;
}

export type RecurringFlag =
  | { kind: "price_change"; recurrenceId: string; payeeName: string | null; expectedCents: number;
    latestCents: number; latestDate: string }
  | { kind: "stale"; recurrenceId: string; payeeName: string | null; expectedSince: string;
    lastSeenDate: string | null };

export function useRecurringReport(asOf: string, enabled = true) {
  return useQuery({
    enabled,
    // Ledger mutations invalidate ["summary"], so report reads live under it.
    queryKey: ["summary", "reports", "recurring", asOf],
    queryFn: () => api.get<RecurringReport>(`/api/v1/reports/recurring?${new URLSearchParams({ asOf })}`),
  });
}
