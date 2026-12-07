import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Bootstrap } from "@/lib/types";

/** Every ledger read lives under this key, so one invalidation after a write refreshes them all. */
export const LEDGER = "ledger";

export function invalidateLedger(client: QueryClient): Promise<void> {
  return client.invalidateQueries({ queryKey: [LEDGER] });
}

export const budgetKey = (month: string) => [LEDGER, "budget", month] as const;
export const billsSummaryKey = (month: string) => [LEDGER, "bills", "summary", month] as const;

/** Everything the shell paints on launch in one round trip; it seeds the current month's plan and bills. */
export function useBootstrap() {
  const client = useQueryClient();
  return useQuery({
    queryKey: [LEDGER, "bootstrap"],
    queryFn: async () => {
      const data = await api.get<Bootstrap>("/api/v1/bootstrap");
      client.setQueryData(budgetKey(data.month), data.budget);
      client.setQueryData(billsSummaryKey(data.month), data.bills);
      return data;
    },
  });
}

export function useCategories() {
  const query = useBootstrap();
  return { ...query, data: query.data?.categories };
}

export function useCategoryGroups() {
  const query = useBootstrap();
  return { ...query, data: query.data?.categoryGroups };
}

/** The household's civil day and current plan month, from the server's clock. */
export function useToday() {
  const query = useBootstrap();
  return { ...query, today: query.data?.today ?? null, month: query.data?.month ?? null };
}

/** One household month's window, for ranges the bootstrap does not carry. */
export function useHouseholdMonth(month: string | undefined) {
  return useQuery({
    queryKey: [LEDGER, "month", month],
    enabled: month !== undefined,
    queryFn: () => api.get<{ month: string; startDate: string; endDate: string }>(`/api/v1/month?month=${encodeURIComponent(month ?? "")}`),
  });
}
