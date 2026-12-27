import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { LedgerSettings } from "@/lib/types";

import { AUTH_STATUS_KEY } from "./auth";
import { invalidateLedger } from "./ledger";

export const SALARY_DAY_MIN = 1;
export const SALARY_DAY_MAX = 28;

/** A new salary day moves every month's window, so the whole ledger refreshes. */
export function useUpdateSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (patch: { salaryDay?: number; timezone?: string; currencyCode?: string }) => api.patch<LedgerSettings>("/api/v1/settings", patch),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: AUTH_STATUS_KEY });
      void invalidateLedger(client);
    },
  });
}
