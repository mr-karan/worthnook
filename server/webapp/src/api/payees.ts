import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { PayeesResponse } from "@/lib/types";

import { qk } from "./keys";

/** `query` narrows on the server, so a name past the most-used page can still be found. */
export function usePayees(enabled = true, query = "") {
  const search = query.trim();
  return useQuery({
    queryKey: search ? [...qk.payees, "search", search] : qk.payees,
    enabled,
    queryFn: () => api.get<PayeesResponse>(search ? `/api/v1/payees?${new URLSearchParams({ query: search })}` : "/api/v1/payees"),
    select: (d) => d.payees,
    placeholderData: keepPreviousData,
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
