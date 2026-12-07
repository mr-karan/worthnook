import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Bill, BillCadence, BillsSummary, Transaction } from "@/lib/types";

import { billsSummaryKey, invalidateLedger, LEDGER } from "./ledger";

export function useBillsSummary(month: string | null) {
  return useQuery({
    queryKey: billsSummaryKey(month ?? ""),
    enabled: month !== null,
    queryFn: () => api.get<BillsSummary>(`/api/v1/bills/summary?month=${encodeURIComponent(month ?? "")}`),
  });
}

/** Every bill, paused ones included; the summary only holds this month's occurrences. */
export function useBills() {
  return useQuery({
    queryKey: [LEDGER, "bills", "list"],
    queryFn: () => api.get<{ bills: Bill[] }>("/api/v1/bills"),
    select: (d) => d.bills,
  });
}

export interface BillInput {
  name: string;
  payeeName: string | null;
  accountId: string;
  categoryId: string | null;
  /** Negative: a bill takes money out. */
  amountCents: number;
  cadence: BillCadence;
  nextDueDate: string;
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

/** Books today's payment for the bill's amount on its account; `id` makes a retry return the same payment. */
export function useMarkBillPaid() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { billId: string; id: string }) =>
      api.post<{ bill: Bill; transaction: Transaction }>(`/api/v1/bills/${vars.billId}/mark-paid`, { id: vars.id }),
    onSuccess: () => invalidateLedger(client),
  });
}
