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
  /** Interest and fees charged from the response's costsSince through asOf. */
  costsYearToDateCents: number;
}

export interface CardCyclesResponse {
  asOf: string;
  costsSince: string;
  cards: CardCycleReport[];
  unconfigured: Array<{ accountId: string; name: string }>;
  frozen: Array<{
    accountId: string;
    name: string;
    since: string;
    /** Purchases from since through asOf; issuer EMI and fee rows do not count. */
    newCharges: { count: number; cents: number; latestDate: string | null };
  }>;
}

/** Without asOf the server reads the household's today. */
export function useCardCycles(asOf?: string, enabled = true) {
  return useQuery({
    queryKey: ["summary", "reports", "card-cycles", asOf ?? "today"],
    enabled,
    queryFn: () => api.get<CardCyclesResponse>(
      `/api/v1/reports/card-cycles${asOf ? `?${new URLSearchParams({ asOf })}` : ""}`,
    ),
  });
}
