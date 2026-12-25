import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Payee } from "@/lib/types";

import { LEDGER } from "./ledger";

/** `query` narrows on the server, so a name past the most-used page can still be found. */
export function usePayees(enabled = true, query = "") {
  const search = query.trim();
  return useQuery({
    queryKey: [LEDGER, "payees", "search", search],
    enabled,
    queryFn: ({ signal }) => api.get<{ payees: Payee[] }>(search ? `/api/v1/payees?${new URLSearchParams({ query: search })}` : "/api/v1/payees", signal),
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
    queryKey: [LEDGER, "payees", "suggestions"],
    enabled,
    queryFn: ({ signal }) => api.get<{ suggestions: EntrySuggestion[] }>("/api/v1/payees/suggestions", signal),
    select: (d) => d.suggestions,
  });
}
