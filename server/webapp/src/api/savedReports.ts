import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { Transaction } from "@/lib/types";
import { invalidateLedger, LEDGER } from "./ledger";

/** The transaction search's own filters, under the server's names. */
export interface ReportFilters {
  query?: string;
  startDate?: string;
  endDate?: string;
  accountId?: string[];
  categoryId?: string[];
  excludeCategoryId?: string[];
  filterPayee?: string[];
  tag?: string[];
  excludeTag?: string[];
  createdBy?: string[];
  uncategorised?: true;
}

export interface SavedReport { id: string; name: string; filters: ReportFilters }
/** A filter value the ledger no longer has. The server then gives no total. */
export interface GoneFilter { filter: "accountId" | "categoryId" | "excludeCategoryId" | "filterPayee" | "tag" | "excludeTag" | "createdBy"; value: string; name: string | null }

interface Part { spendingCents: number; count: number }
interface SpendingTotals extends Part {
  refundsCents: number;
  startDate: string | null;
  endDate: string | null;
  categories: Array<Part & { categoryId: string | null; name: string }>;
  payees: Array<Part & { payeeName: string | null }>;
  periods: Array<Part & { startDate: string; endDate: string }>;
  largest: Transaction[];
}

const PATH = "/api/v1/reports/saved";

export const savedReportsQuery = queryOptions({
  queryKey: [LEDGER, "saved-reports"],
  queryFn: ({ signal }) => api.get<{ reports: Array<SavedReport & { gone: GoneFilter[]; spendingCents: number | null; count: number | null; startDate: string | null; endDate: string | null }> }>(PATH, signal),
});

export const savedReportQuery = (id: string) => queryOptions({
  queryKey: [LEDGER, "saved-reports", id],
  queryFn: ({ signal }) => api.get<{ report: SavedReport; gone: GoneFilter[]; totals: SpendingTotals | null }>(`${PATH}/${encodeURIComponent(id)}`, signal),
});

export const useSavedReport = (id: string | null) => useQuery({ ...savedReportQuery(id ?? ""), enabled: id !== null });

/** Creates without an id, otherwise changes only what is given. */
export function useSaveReport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id?: string; name?: string; filters?: ReportFilters }) =>
      id ? api.patch<{ report: SavedReport }>(`${PATH}/${encodeURIComponent(id)}`, body) : api.post<{ report: SavedReport }>(PATH, body),
    onSuccess: () => { void invalidateLedger(client); },
  });
}

export function useDeleteReport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del(`${PATH}/${encodeURIComponent(id)}`),
    onSuccess: () => { void invalidateLedger(client); },
  });
}
