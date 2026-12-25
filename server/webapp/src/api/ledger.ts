import { type QueryClient, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Bootstrap } from "@/lib/types";

/** Every ledger read lives under this key, so one invalidation after a write refreshes them all. */
export const LEDGER = "ledger";

export function invalidateLedger(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: [LEDGER] });
}

export const budgetKey = (month: string) => [LEDGER, "budget", month] as const;

export const bootstrapKey = [LEDGER, "bootstrap"] as const;

export function useBootstrap() {
  return useQuery({
    queryKey: bootstrapKey,
    queryFn: ({ signal }) => api.get<Bootstrap>("/api/v1/bootstrap", signal),
  });
}

/** One household month's window, for ranges the bootstrap does not carry. */
export function useHouseholdMonth(month: string | undefined) {
  return useQuery({
    queryKey: [LEDGER, "month", month],
    enabled: month !== undefined,
    queryFn: ({ signal }) => api.get<{ month: string; startDate: string; endDate: string }>(`/api/v1/month?month=${encodeURIComponent(month ?? "")}`, signal),
  });
}
