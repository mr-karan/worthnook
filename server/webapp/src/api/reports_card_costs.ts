import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

export const CARD_COST_KINDS = ["interest", "late_fee", "forex", "annual_fee", "processing_fee", "gst"] as const;
export type CardCostKind = typeof CARD_COST_KINDS[number];

export interface CostTotals {
  byKind: Record<CardCostKind, number>;
  totalCents: number;
}

export interface CardCostsResponse extends CostTotals {
  startDate: string;
  endDate: string;
  months: Array<CostTotals & { month: string }>;
  cards: Array<CostTotals & { accountId: string; name: string }>;
}

export function useCardCosts(startDate: string, endDate: string) {
  return useQuery({
    queryKey: ["summary", "reports", "card-costs", startDate, endDate],
    queryFn: () => api.get<CardCostsResponse>(
      `/api/v1/reports/card-costs?${new URLSearchParams({ startDate, endDate })}`,
    ),
  });
}
