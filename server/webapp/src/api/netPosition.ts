import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";

export interface NetPositionAccount {
  id: string;
  name: string;
  kind: string;
  side: "asset" | "debt";
  balanceCents: number;
  balancePlanCents: number;
}

export interface NetPositionMonth {
  month: string;
  /** Month end, or today for the current month. */
  asOf: string;
  assetsCents: number;
  debtsCents: number;
  netCents: number;
}

export interface NetPositionResponse {
  asOf: string;
  /** On-budget cash plus tracking assets. */
  assetsCents: number;
  /** Cards, loans and tracking liabilities, positive while owed. */
  debtsCents: number;
  netCents: number;
  accounts: NetPositionAccount[];
  months: NetPositionMonth[];
}

export function useNetPosition(enabled = true, months = 12) {
  return useQuery({
    // Ledger mutations invalidate ["summary"], so report reads live under it.
    queryKey: ["summary", "net-position", months],
    enabled,
    queryFn: () => api.get<NetPositionResponse>(`/api/v1/net-position?${new URLSearchParams({ months: String(months) })}`),
  });
}
