import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { TransactionTag } from "@/lib/types";

import { qk } from "./keys";

export function useTags(enabled = true) {
  return useQuery({
    queryKey: qk.tags,
    enabled,
    queryFn: () => api.get<{ tags: TransactionTag[] }>("/api/v1/tags"),
    select: (result) => result.tags,
  });
}

export function useCreateTag() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; color?: number | null }) =>
      api.post<{ tag: TransactionTag }>("/api/v1/tags", body),
    onSuccess: () => void client.invalidateQueries({ queryKey: qk.tags }),
  });
}
