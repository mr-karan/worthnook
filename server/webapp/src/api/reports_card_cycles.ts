import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

export interface CycleBounds {
  startDate: string;
  endDate: string;
}

export type StatementStatus =
  | { kind: "paid" }
  | { kind: "due"; daysLeft: number }
  | { kind: "overdue"; daysOverdue: number }
  | { kind: "no_due_day" };

export interface CardCycleReport {
  accountId: string;
  name: string;
  statementDay: number;
  paymentDueDay: number | null;
  currentCycle: CycleBounds;
  /** Oldest first; the last one is the open cycle, counted through asOf. */
  cycles: Array<CycleBounds & { spendingCents: number; current: boolean }>;
  lastStatement: {
    statementDate: string;
    dueDate: string | null;
    paymentCents: number;
    status: StatementStatus;
  };
}

export interface CardCyclesResponse {
  asOf: string;
  cards: CardCycleReport[];
  unconfigured: Array<{ accountId: string; name: string }>;
}

export function useCardCycles(asOf: string) {
  return useQuery({
    // Ledger mutations invalidate ["summary"], so report reads live under it.
    queryKey: ["summary", "reports", "card-cycles", asOf],
    queryFn: () => api.get<CardCyclesResponse>(
      `/api/v1/reports/card-cycles?${new URLSearchParams({ asOf })}`,
    ),
  });
}
