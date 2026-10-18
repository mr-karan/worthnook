import { useQuery } from "@tanstack/react-query";
import type { HouseholdMonth } from "../../../src/month";
import { api } from "@/lib/api";

export function useHouseholdMonth(month?: string, enabled = true) {
  return useQuery({
    queryKey: ["summary", "month", month ?? "current"], enabled,
    queryFn: () => api.get<HouseholdMonth>(`/api/v1/month${month ? `?month=${month}` : ""}`),
  });
}
