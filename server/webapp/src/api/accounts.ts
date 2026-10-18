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
  /** Must be one of the taxonomy strings `accountNavGroup`/`isBankAccount`
      already understand, or the account lands in the wrong sidebar group. */
  kind: string;
  openingBalanceCents: number;
  onBudget: boolean;
  sortOrder: number;
  ownerUserId: string | null;
  /** Sent only for a credit card; the server refuses billing days on other kinds. */
  statementDay?: number | null;
  paymentDueDay?: number | null;
}

/**
 * Create an account (POST /api/v1/accounts). It changes every balance-bearing
 * readout (planning snapshot, card obligations, salary cycle, cash-flow
 * summaries, the envelope plan via Ready-to-Assign), so all those caches are invalidated together.
 */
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
}

/** Change an account's owner and, for a card, billing days. Both move household
 *  split and card cycles, so ledger caches are invalidated. */
export function useUpdateAccountSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, ...body }: UpdateAccountSettingsVars) =>
      api.patch<{ account: Account }>(`/api/v1/accounts/${accountId}`, body),
    onSuccess: () => invalidateLedger(client),
  });
}

/**
 * Reconcile (#42): submit the bank's actual balance. With createAdjustment the
 * server may create one adjustment txn and lock the cleared rows; without it, a
 * non-zero diff is only reported.
 */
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

/** Set an asset or liability account's balance. The server books the
 *  difference as one adjustment, which moves the net position and no cash-flow
 *  figure. */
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
