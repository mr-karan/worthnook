import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

import { invalidateLedger, LEDGER } from "./ledger";

export type Values = Record<string, string | number | null> | null;
export interface ChangedRow { table: string; key: Record<string, string | number | null>; name?: string; amountCents?: number; before: Values; after: Values }

/** One saved change. `rows` holds the first few, and `rowCounts` counts all of them by table. */
export interface Change {
  id: number;
  at: number;
  actor: string | null;
  operation: string | null;
  undoes: number | null;
  undone: boolean;
  rowCounts: Record<string, number>;
  rows: ChangedRow[];
}

const PAGE = 30;

export function useChanges() {
  return useInfiniteQuery({
    queryKey: [LEDGER, "changes"],
    initialPageParam: "",
    queryFn: ({ pageParam, signal }) => api.get<{ changes: Change[] }>(`/api/v1/changes?limit=${PAGE}${pageParam}`, signal),
    getNextPageParam: ({ changes }) => changes.length === PAGE ? `&before=${changes.at(-1)!.id}` : undefined,
  });
}

export function useUndoChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post("/api/v1/changes/undo", { id }),
    // Also after a refusal: something moved since the list was read.
    onSettled: () => invalidateLedger(client),
  });
}
