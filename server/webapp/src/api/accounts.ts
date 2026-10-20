import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Account, AccountsResponse, BalanceUpdateResult, ReconcileResult } from "@/lib/types";

import { qk } from "./keys";
import { invalidateLedger } from "./invalidateLedger";

export function useAccounts(enabled = true) {
  return useQuery({
    queryKey: qk.accounts,
    enabled,
    queryFn: () => api.get<AccountsResponse>("/api/v1/accounts"),
    select: (d) => d.accounts,
  });
}

export interface CreateAccountVars {
  name: string;
  kind: string;
  openingBalanceCents: number;
  onBudget: boolean;
  sortOrder: number;
  ownerUserId: string | null;
  /** Sent only for a credit card; the server refuses billing days on other kinds. */
  statementDay?: number | null;
  paymentDueDay?: number | null;
}

export function useCreateAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: CreateAccountVars) =>
      api.post<{ account: Account }>("/api/v1/accounts", vars),
    onSuccess: () => invalidateLedger(client),
  });
}

export interface UpdateAccountSettingsVars {
  accountId: string;
  ownerUserId: string | null;
  statementDay?: number | null;
  paymentDueDay?: number | null;
  frozenSince?: string | null;
}

export function useUpdateAccountSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, ...body }: UpdateAccountSettingsVars) =>
      api.patch<{ account: Account }>(`/api/v1/accounts/${accountId}`, body),
    onSuccess: () => invalidateLedger(client),
  });
}

/** Without `createAdjustment` a non-zero difference is only reported; with it the server books one adjustment and locks the cleared rows. */
export function useReconcileAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: {
      accountId: string;
      targetBalanceCents: number;
      createAdjustment?: boolean;
      asOf?: string;
    }) =>
      api.post<ReconcileResult>(`/api/v1/accounts/${vars.accountId}/reconcile`, {
        targetBalanceCents: vars.targetBalanceCents,
        createAdjustment: vars.createAdjustment,
        asOf: vars.asOf,
      }),
    onSuccess: () => invalidateLedger(client),
  });
}

/** The server books the difference as one adjustment: it moves net position, never a cash-flow figure. */
export function useUpdateTrackingBalance() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { accountId: string; balanceCents: number }) =>
      api.post<BalanceUpdateResult>(`/api/v1/accounts/${vars.accountId}/balance`, {
        balanceCents: vars.balanceCents,
      }),
    onSuccess: () => invalidateLedger(client),
  });
}
