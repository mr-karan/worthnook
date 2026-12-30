import { type QueryClient, queryOptions, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Bootstrap } from "@/lib/types";

/** Every ledger read lives under this key, so one invalidation after a write refreshes them all. */
export const LEDGER = "ledger";

/** How many refreshes have begun, so an event that arrives before one can tell it is already covered. */
export let ledgerRefreshes = 0;

export function invalidateLedger(client: QueryClient): Promise<void> {
  ledgerRefreshes += 1;
  // A read already under way may predate the write, and invalidating alone leaves a first load running.
  void client.cancelQueries({ queryKey: [LEDGER] });
  return client.invalidateQueries({ queryKey: [LEDGER] });
}

export const budgetKey = (month: string) => [LEDGER, "budget", month] as const;

export const bootstrapKey = [LEDGER, "bootstrap"] as const;

export const bootstrapQuery = queryOptions({
  queryKey: bootstrapKey,
  queryFn: ({ signal }) => api.get<Bootstrap>("/api/v1/bootstrap", signal),
});

/** Every category by name, the hidden ones too. `categories` alone is the list to choose from. */
export const namedCategories = (data: Bootstrap | undefined) => data ? [...data.categories, ...data.hiddenCategories ?? []] : [];

export const useBootstrap = () => useQuery(bootstrapQuery);

/** One household month's window, for ranges the bootstrap does not carry. */
export function useHouseholdMonth(month: string | undefined) {
  return useQuery({
    queryKey: [LEDGER, "month", month],
    enabled: month !== undefined,
    queryFn: ({ signal }) => api.get<{ month: string; startDate: string; endDate: string }>(`/api/v1/month?month=${encodeURIComponent(month ?? "")}`, signal),
  });
}
