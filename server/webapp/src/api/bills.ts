import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api, ApiError } from "@/lib/api";
import type { Bill, BillCadence, Transaction } from "@/lib/types";

import { invalidateLedger } from "./ledger";

export interface BillInput {
  name: string;
  payeeName: string | null;
  accountId: string;
  categoryId: string | null;
  /** Negative for bills, positive for expected deposits. */
  amountCents: number;
  cadence: BillCadence;
  nextDueDate: string;
  endDate: string | null;
  active?: boolean;
  autopay: boolean;
  remindDaysBefore: number;
}

export function useSaveBill() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: BillInput & { id?: string }) =>
      id === undefined
        ? api.post<{ bill: Bill }>("/api/v1/bills", input)
        : api.patch<{ bill: Bill }>(`/api/v1/bills/${id}`, input),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useDeleteBill() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ deleted: true }>(`/api/v1/bills/${id}`),
    onSuccess: () => invalidateLedger(client),
  });
}

/** Passes over one date without a payment. */
export function useSkipBill() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ billId, dueDate }: { billId: string; dueDate: string }) =>
      api.post<{ bill: Bill; changeId: number | null }>(`/api/v1/bills/${billId}/skip`, { dueDate }),
    onError: (error) => { if (error instanceof ApiError && error.status === 409) return invalidateLedger(client); },
    onSuccess: () => invalidateLedger(client),
  });
}

type BillPayment = { billId: string; dueDate: string } & (
  | { id: string; transactionId?: never }
  | { transactionId: string; id?: never }
);

export function useMarkBillPaid() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ billId, ...body }: BillPayment) =>
      api.post<{ bill: Bill; transaction: Transaction; changeId: number | null }>(`/api/v1/bills/${billId}/mark-paid`, body),
    onError: (error) => { if (error instanceof ApiError && error.status === 409) return invalidateLedger(client); },
    onSuccess: () => invalidateLedger(client),
  });
}
