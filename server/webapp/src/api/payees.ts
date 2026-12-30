import { useEffect, useState } from "react";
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

/** The category to suggest for money out to this payee or in from it, asked for once typing stops. Null until the answer is for this name. */
export function usePayeeCategory(payee: string, direction: "out" | "in", enabled: boolean): string | null {
  const name = payee.trim();
  const [settled, setSettled] = useState(name);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(name), 150);
    return () => clearTimeout(timer);
  }, [name]);
  const { data } = useQuery({
    queryKey: [LEDGER, "payees", "category", direction, settled],
    enabled: enabled && settled !== "",
    // The next expense must not start from what was remembered before the last one.
    gcTime: 0,
    queryFn: ({ signal }) => api.get<{ categoryId: string | null }>(`/api/v1/payees/category?${new URLSearchParams({ payee: settled, ...(direction === "in" && { direction }) })}`, signal),
  });
  return enabled && settled === name ? data?.categoryId ?? null : null;
}

export interface EntrySuggestion {
  kind: "frequent" | "recent";
  text: string;
  payeeName: string;
  accountId: string | null;
}

export function usePayeeSuggestions(enabled = true, direction: "out" | "in" = "out") {
  return useQuery({
    queryKey: [LEDGER, "payees", "suggestions", direction],
    enabled,
    queryFn: ({ signal }) => api.get<{ suggestions: EntrySuggestion[] }>(`/api/v1/payees/suggestions${direction === "in" ? "?direction=in" : ""}`, signal),
    select: (d) => d.suggestions,
  });
}
