import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Account, AccountKind } from "@/lib/types";

import { invalidateLedger, LEDGER } from "./ledger";

/** Every account, archived included, with live balances. */
export const accountsQuery = queryOptions({
  queryKey: [LEDGER, "accounts"],
  queryFn: ({ signal }) => api.get<{ accounts: Account[] }>("/api/v1/accounts", signal),
  select: (d) => d.accounts,
});

export const useAccounts = (enabled = true) => useQuery({ ...accountsQuery, enabled });

interface Review {
  accountId: string;
  today: string;
  revision: string;
  balanceCents: number;
  clearedBalanceCents: number;
  entries: { id: string; date: string; name: string; amountCents: number; cleared: boolean }[];
}

export function useAccountReview(accountId: string) {
  return useQuery({
    queryKey: [LEDGER, "reconcile", accountId],
    queryFn: ({ signal }) => api.get<Review>(`/api/v1/accounts/${accountId}/reconcile`, signal),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

export interface AccountInput {
  name: string;
  kind: AccountKind;
  last4: string | null;
  openingBalanceCents: number;
  statementDay: number | null;
  paymentDueDay: number | null;
}

export function useCreateAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: AccountInput & { id: string }) => api.post<{ account: Account }>("/api/v1/accounts", vars),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useUpdateAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...patch }: Partial<AccountInput> & { id: string; archived?: boolean; adjustmentCents?: number }) =>
      api.patch<{ account: Account; changeId: number | null }>(`/api/v1/accounts/${id}`, patch),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useDeleteAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ changeId: number | null }>(`/api/v1/accounts/${id}`),
    onSuccess: () => invalidateLedger(client),
  });
}
