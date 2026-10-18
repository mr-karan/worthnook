import { useOverview } from "./overview";

/** The server's configured timezone owns the household calendar day. */
export function useHouseholdToday(enabled = true) {
  const overview = useOverview(undefined, enabled);
  return { ...overview, today: overview.data?.period.today ?? null, month: overview.data?.period.month ?? null };
}
