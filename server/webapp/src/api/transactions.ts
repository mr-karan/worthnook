import { queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import { api } from "@/lib/api";
import type { DateRange } from "@/lib/dates";
import type { Transaction } from "@/lib/types";

import { qk } from "./keys";
import { invalidateLedger } from "./invalidateLedger";

const SEARCH_PAGE_SIZE = 200;

/** Set when a row reads like a card payment that still counts as spending or income. */
export interface CardPaymentHint {
  signal: { side: "bank_debit" | "card_credit"; confidence: "strong" | "weak"; issuerHint: string | null; matchedOn: string };
  /** The card or bank account the wording names, when exactly one fits. */
  suggestedCounterpartAccountId: string | null;
  /** Unlinked opposite rows on that account within three days. */
  counterpartTransactionIds: string[];
}

export interface TransactionDetail {
  transaction: Transaction;
  revision: string;
  cardPayment: CardPaymentHint | null;
}

export function transactionQuery(id: string | null, enabled = true) {
  return queryOptions({
    queryKey: ["transactions", "detail", id],
    enabled: enabled && id !== null,
    queryFn: () => api.get<TransactionDetail>(`/api/v1/transactions/${encodeURIComponent(id ?? "")}`),
  });
}

export function transactionActivityUrl(id: string): string {
  return `/transactions?range=all&transaction=${encodeURIComponent(id)}`;
}

export interface RegisterTotals {
  inflowCents: number;
  outflowCents: number;
  netCents: number;
  metricCents: number | null;
  entryCount: number;
  uncategorizedCount: number;
  groupNets: Array<{ key: string; netCents: number; startDate?: string; endDate?: string }>;
  monthNets?: Array<{ key: string; netCents: number; startDate: string; endDate: string }>;
}

export interface AccountActivity { accountId: string; entries: number; spentCents: number }

interface TransactionSearchResponse {
  transactions: Transaction[];
  nextCursor: string | null;
  totals?: RegisterTotals;
}

export interface TransactionUpdate {
  accountId?: string;
  categoryId?: string | null;
  payeeName?: string | null;
  amountCents?: number;
  date?: string;
  notes?: string | null;
  cleared?: boolean;
  originalAmountCents?: number | null;
  originalCurrency?: string | null;
}

export function transactionSearchPath(
  range: DateRange,
  accountId?: string,
  query?: string,
  cursor?: string | null,
  tagIds: string[] = [],
  metric?: string,
  totalsFilters?: string,
): string {
  const p = new URLSearchParams({
    startDate: range.startDate,
    endDate: range.endDate,
    limit: String(SEARCH_PAGE_SIZE),
  });
  // The register's filters may already name this account; one value is enough.
  if (accountId && !new URLSearchParams(totalsFilters).getAll("accountId").includes(accountId)) p.set("accountId", accountId);
  if (query?.trim()) p.set("query", query.trim());
  for (const tagId of tagIds) p.append("tagId", tagId);
  if (cursor) p.set("cursor", cursor);
  if (metric) p.set("metric", metric);
  if (!cursor && totalsFilters !== undefined) p.set("totals", "register");
  if (totalsFilters !== undefined) {
    new URLSearchParams(totalsFilters).forEach((value, key) => p.append(key, value));
  }
  return `/api/v1/transactions/search?${p.toString()}`;
}

/** The same filters as the register's search, minus its paging: the CSV holds every matching row. */
export function transactionExportPath(
  range: DateRange,
  accountId?: string,
  query?: string,
  tagIds: string[] = [],
  metric?: string,
  totalsFilters?: string,
): string {
  const search = new URL(transactionSearchPath(range, accountId, query, null, tagIds, metric, totalsFilters), "https://worthnook.invalid");
  for (const paging of ["limit", "cursor", "totals"]) search.searchParams.delete(paging);
  return `/api/v1/transactions/export.csv?${search.searchParams.toString()}`;
}

/** Fetch the CSV through the API client, so a 401 sends the person to login, and save it. */
export async function downloadTransactionsCsv(path: string): Promise<void> {
  const { blob, filename } = await api.download(path);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename ?? "worthnook.csv";
  link.click();
  // The browser has taken the download once click() returns; a later revoke
  // only keeps the object URL alive long enough for slower engines.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Load cursor pages until the server exhausts its opaque cursor, so every
 * matching register row is available without a fixed row cap. A failed page
 * stops the drain: the rows so far stay, `isComplete` stays false, and the
 * caller's `fetchNextPage()` is the explicit retry. */
export function useCompleteTransactions(
  range: DateRange,
  accountId?: string,
  query?: string,
  enabled = true,
  tagIds: string[] = [],
  metric?: string,
  totalsFilters?: string,
) {
  const search = query?.trim() || undefined;
  const stableTagIds = [...new Set(tagIds)].sort();
  const result = useInfiniteQuery({
    queryKey: ["transaction-search", range, accountId, search, stableTagIds, metric, totalsFilters],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.get<TransactionSearchResponse>(transactionSearchPath(range, accountId, search, pageParam, stableTagIds, metric, totalsFilters)),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const { fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError, isLoading } = result;
  useEffect(() => {
    if (enabled && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [enabled, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError]);
  const transactions = useMemo(
    () => result.data?.pages.flatMap((page) => page.transactions) ?? [],
    [result.data],
  );
  return {
    ...result,
    transactions,
    totals: result.data?.pages[0]?.totals,
    isComplete: !isLoading && !hasNextPage && !isFetchingNextPage,
  };
}

/** The server owns eligibility; a register page must not reclassify rows. */
export function useUncategorisedTransactions(range: DateRange, enabled = true) {
  const params = new URLSearchParams({ startDate: range.startDate, endDate: range.endDate, uncategorised: "true", limit: "50" });
  return useQuery({
    queryKey: ["transactions", "uncategorised", range],
    enabled,
    queryFn: () => api.get<TransactionSearchResponse>(`/api/v1/transactions/search?${params}`),
    select: (response) => response.transactions,
  });
}

export function useAccountActivity(range: DateRange, enabled = true) {
  const params = new URLSearchParams({ startDate: range.startDate, endDate: range.endDate, limit: "1", totals: "accounts" });
  return useQuery({
    queryKey: ["transactions", "account-activity", range],
    enabled,
    queryFn: () => api.get<{ totals: AccountActivity[] }>(`/api/v1/transactions/search?${params}`),
    select: (response) => response.totals,
  });
}

/** Create a manual transaction. `origin`/`cleared` default server-side. */
export function useCreateTransaction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      accountId: string;
      amountCents: number;
      date: string;
      categoryId?: string | null;
      categoryHintId?: string;
      payeeName?: string | null;
      notes?: string | null;
      transferAccountId?: string | null;
    }) => api.post<{ transaction: Transaction }>("/api/v1/transactions", body),
    onSuccess: () => invalidateLedger(client),
  });
}

/** Set one category on many rows at once (register selection). One PATCH per
 *  row; the cache is refreshed once at the end. */
export function useBulkSetCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (vars: { ids: string[]; categoryId: string | null }) => {
      const results = await Promise.allSettled(
        vars.ids.map((id) => api.patch(`/api/v1/transactions/${id}`, { categoryId: vars.categoryId })),
      );
      const succeeded = results.filter((result) => result.status === "fulfilled").length;
      if (succeeded !== results.length) {
        throw new Error(`Categorised ${succeeded} of ${results.length} transactions. Refresh and try the rest again.`);
      }
      return succeeded;
    },
    onSettled: () => invalidateLedger(client),
  });
}

export function useUpdateTransaction() {
  const client = useQueryClient();
  return useMutation({
    // `revision` comes from GET /transactions/{id}. With it the server refuses
    // the write with a 412 when the row changed since that read.
    mutationFn: (vars: { id: string; patch: TransactionUpdate; revision?: string }) =>
      vars.revision === undefined
        ? api.patch<{ transaction: Transaction }>(`/api/v1/transactions/${vars.id}`, vars.patch)
        : api.patch<{ transaction: Transaction }>(`/api/v1/transactions/${vars.id}`, vars.patch, { "If-Match": `"${vars.revision}"` }),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useSetTransactionTags() {
  const client = useQueryClient();
  return useMutation({
    // With `revision` the server refuses the write with a 412 when the row or its tags changed since that read.
    mutationFn: (vars: { id: string; tagIds: string[]; revision?: string }) =>
      vars.revision === undefined
        ? api.put<{ transaction: Transaction; revision: string }>(`/api/v1/transactions/${vars.id}/tags`, { tagIds: vars.tagIds })
        : api.put<{ transaction: Transaction; revision: string }>(`/api/v1/transactions/${vars.id}/tags`, { tagIds: vars.tagIds }, { "If-Match": `"${vars.revision}"` }),
    onSuccess: () => invalidateLedger(client),
  });
}

export interface ConvertToTransferResult {
  transaction: Transaction;
  mirror: Transaction;
  linkedExisting: boolean;
}

/** Make a row one leg of a card payment transfer. A 409 carries `candidates`
 *  when several rows on the other account could be the other leg. */
export function useConvertToTransfer() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; counterpartAccountId: string; counterpartTransactionId?: string }) =>
      api.post<ConvertToTransferResult>(`/api/v1/transactions/${encodeURIComponent(vars.id)}/convert-to-transfer`, {
        counterpartAccountId: vars.counterpartAccountId,
        ...(vars.counterpartTransactionId === undefined ? {} : { counterpartTransactionId: vars.counterpartTransactionId }),
      }),
    onSuccess: () => invalidateLedger(client),
  });
}

export function useDeleteTransaction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ deleted: boolean; id: string }>(`/api/v1/transactions/${id}`),
    onSuccess: () => invalidateLedger(client),
  });
}


export interface CategorySuggestion {
  categoryId: string;
  source: "rule" | "history";
}

/** Get the category the server would choose for this payee on creation.
 * The caller debounces the payee value and skips blank names. */
export function useCategorySuggestion(payeeName: string, notes: string, enabled = true) {
  const trimmed = payeeName.trim();
  return useQuery({
    queryKey: [...qk.categorySuggestion, trimmed, notes.trim()],
    enabled: enabled && trimmed.length > 0,
    staleTime: 60_000,
    queryFn: () =>
      api.get<{ suggestion: CategorySuggestion | null }>(
        `/api/v1/transactions/suggest-category?payeeName=${encodeURIComponent(trimmed)}${notes.trim() ? `&notes=${encodeURIComponent(notes.trim())}` : ""}`,
      ),
    select: (d) => d.suggestion,
  });
}
