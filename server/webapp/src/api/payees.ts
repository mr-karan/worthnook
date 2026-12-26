import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Payee } from "@/lib/types";

import { LEDGER } from "./ledger";

export const payeesQuery = (search = "") =>
  queryOptions({
    queryKey: [LEDGER, "payees", "search", search],
    queryFn: ({ signal }) => api.get<{ payees: Payee[] }>(search ? `/api/v1/payees?${new URLSearchParams({ query: search })}` : "/api/v1/payees", signal),
    select: (d) => d.payees,
  });

/** `query` narrows on the server, so a name past the most-used page can still be found. */
export const usePayees = (enabled = true, query = "") => useQuery({ ...payeesQuery(query.trim()), enabled, placeholderData: keepPreviousData });

export interface EntrySuggestion {
  kind: "frequent" | "recent";
  text: string;
  payeeName: string;
  accountId: string | null;
}

export function usePayeeSuggestions(enabled = true) {
  return useQuery({
    queryKey: [LEDGER, "payees", "suggestions"],
    enabled,
    queryFn: ({ signal }) => api.get<{ suggestions: EntrySuggestion[] }>("/api/v1/payees/suggestions", signal),
    select: (d) => d.suggestions,
  });
}
