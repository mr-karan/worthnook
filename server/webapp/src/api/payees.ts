import { useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { PayeesResponse } from "@/lib/types";

import { qk } from "./keys";

export function usePayees(enabled = true) {
  return useQuery({
    queryKey: qk.payees,
    enabled,
    queryFn: () => api.get<PayeesResponse>("/api/v1/payees"),
    select: (d) => d.payees,
  });
}

export interface EntrySuggestion {
  kind: "frequent" | "recent";
  text: string;
  payeeName: string;
  accountId: string | null;
}

export function usePayeeSuggestions(enabled = true) {
  return useQuery({
    queryKey: qk.payeeSuggestions,
    enabled,
    queryFn: () => api.get<{ suggestions: EntrySuggestion[] }>("/api/v1/payees/suggestions"),
    select: (d) => d.suggestions,
  });
}
