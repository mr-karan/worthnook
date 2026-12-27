import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { invalidateLedger, LEDGER } from "./ledger";

export interface Tag { name: string; count: number }
interface Changed { changedCount: number; changeId: number | null }

const PATH = "/api/v1/tags";

export const useTags = () => useQuery({
  queryKey: [LEDGER, "tags"],
  queryFn: ({ signal }) => api.get<{ tags: Tag[] }>(PATH, signal),
  select: (d) => d.tags,
});

/** Another tag's name merges the two. */
export function useRenameTag() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { tag: string; name: string }) => api.patch<Changed & { tag: string }>(PATH, body),
    onSuccess: () => { void invalidateLedger(client); },
  });
}

export function useDeleteTag() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (tag: string) => api.del<Changed>(`${PATH}?${new URLSearchParams({ tag })}`),
    onSuccess: () => { void invalidateLedger(client); },
  });
}
