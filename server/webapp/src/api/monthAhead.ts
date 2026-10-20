import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

export type MonthAheadState = "ahead" | "current" | "behind" | "no_targets";

/** GET /api/v1/budget/month-ahead: every figure is the server's. Render, never add. */
export interface MonthAhead {
  today: string;
  month: string;
  state: MonthAheadState;
  fundedThrough: string | null;
  daysAhead: number;
  next: {
    month: string;
    startDate: string;
    endDate: string;
    targetsCostCents: number;
    neededCents: number;
    assignedCents: number;
    toGoCents: number;
    assignableCents: number;
  };
  expectedIncome: { cents: number | null; basisMonths: number };
}

// Under ["budget"], so every ledger write refreshes it.
export function useMonthAhead(enabled = true) {
  return useQuery({
    queryKey: ["budget", "month-ahead"],
    enabled,
    queryFn: () => api.get<MonthAhead>("/api/v1/budget/month-ahead"),
  });
}
