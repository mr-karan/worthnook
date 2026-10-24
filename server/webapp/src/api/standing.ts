import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

export type CardBillState = "overdue" | "short" | "covered" | "not_in_plan";

/** GET /api/v1/standing: every figure is the server's. Render, never add. */
export interface Standing {
  currencyCode: string;
  month: string;
  today: string;
  nextSalaryDate: string;
  readyToAssign: { cents: number; state: "unassigned" | "assigned" | "over_assigned" };
  actions: {
    overspent: { cents: number; categories: Array<{ categoryId: string; name: string; availableCents: number }> };
    underfunded: { count: number; cents: number };
    cardBills: Array<{
      accountId: string;
      name: string;
      dueDate: string;
      owedCents: number;
      envelopeAvailableCents: number | null;
      shortCents: number;
      state: CardBillState;
    }>;
    /** Bank messages waiting for a person: pending or unreadable captures. */
    bankMessages: { count: number };
  };
  runway: {
    months: number | null;
    averageMonthlySpendingCents: number | null;
    basisMonths: number;
    ageOfMoneyDays: number | null;
  };
  netPosition: { assetsCents: number; debtsCents: number; netCents: number };
  setup: { hasAccount: boolean; hasAssigned: boolean; hasTransaction: boolean };
}

export function useStanding(enabled = true) {
  return useQuery({
    queryKey: ["summary", "standing"],
    enabled,
    queryFn: () => api.get<Standing>("/api/v1/standing"),
  });
}
