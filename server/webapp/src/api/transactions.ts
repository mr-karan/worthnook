import { type InfiniteData, infiniteQueryOptions, queryOptions, useInfiniteQuery, useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { api, ApiError } from "@/lib/api";
import type { DateRange } from "@/lib/dates";
import { sameTags } from "@/lib/tags";
import type { Transaction } from "@/lib/types";

import { invalidateLedger, LEDGER } from "./ledger";
import type { OverviewResponse } from "./overview";

const SEARCH_PAGE_SIZE = 200;

export function useTransaction(id: string | null) {
  return useQuery({
    queryKey: [LEDGER, "transaction", id],
    enabled: id !== null,
    retry: false,
    queryFn: ({ signal }) => api.get<{ transaction: Transaction }>(`/api/v1/transactions/${encodeURIComponent(id ?? "")}`, signal),
    select: (d) => d.transaction,
  });
}

/** The name of the agent that added it with access to add expenses only, or null. */
export const useAddedBy = (id: string, enabled: boolean) => useQuery({
  queryKey: [LEDGER, "transaction", id],
  enabled,
  retry: false,
  queryFn: ({ signal }) => api.get<{ transaction: Transaction; addedBy: string | null }>(`/api/v1/transactions/${encodeURIComponent(id)}`, signal),
  select: (d) => d.addedBy,
});

/** The server's figures for the whole filtered window, never a sum of a loaded page. */
export interface RegisterTotals {
  inflowCents: number;
  outflowCents: number;
  netCents: number;
  metricCents: number | null;
  incomeCents: number;
  investingCents: number;
  spendingCents: number;
  refundsCents: number;
  incomeAfterSpendingCents: number;
  entryCount: number;
  uncategorizedCount: number;
  groupNets: Array<{ key: string; netCents: number; startDate: string; endDate: string }>;
  monthNets: Array<{ key: string; netCents: number; startDate: string; endDate: string }>;
}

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
  tags?: string[];
}

/** `filters` holds the server's own search keys (accountId, categoryId, filterFlow, …) as a query string. */
function searchParams(range: DateRange, filters: string, query?: string, metric?: string) {
  const p = new URLSearchParams({ startDate: range.startDate, endDate: range.endDate });
  if (query?.trim()) p.set("query", query.trim());
  if (metric) p.set("metric", metric);
  new URLSearchParams(filters).forEach((value, key) => p.append(key, value));
  return p;
}

export function transactionSearchPath(range: DateRange, filters: string, query?: string, metric?: string, cursor?: string | null): string {
  const p = searchParams(range, filters, query, metric);
  p.set("limit", String(SEARCH_PAGE_SIZE));
  if (cursor) p.set("cursor", cursor);
  else p.set("totals", "register");
  return `/api/v1/transactions/search?${p}`;
}

/** The same search without transfers, which cannot be selected. */
export function selectableSearch(range: DateRange, filters: string, query?: string, metric?: string): string {
  const p = searchParams(range, filters, query, metric);
  p.set("filterType", "standard");
  return p.toString();
}

/** How many transactions a search lists on all its pages. */
export const useSearchCount = (search: string, enabled: boolean) => useQuery({
  queryKey: [LEDGER, "transaction-count", search],
  enabled,
  queryFn: ({ signal }) => api.get<TransactionSearchResponse>(`/api/v1/transactions/search?${search}&totals=register&limit=1`, signal),
  select: (d) => d.totals?.entryCount,
});

export const transactionPagesQuery = (range: DateRange, filters: string, search?: string, metric?: string) =>
  infiniteQueryOptions({
    queryKey: [LEDGER, "transaction-search", range, filters, search, metric],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.get<TransactionSearchResponse>(transactionSearchPath(range, filters, search, metric, pageParam), signal),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

/** Loads one cursor page at a time; `totals` from the first page already cover every matching row. */
export function useTransactionPages(range: DateRange, filters: string, query?: string, metric?: string, enabled = true) {
  const txnQ = useInfiniteQuery({ ...transactionPagesQuery(range, filters, query?.trim() || undefined, metric), enabled });
  const transactions = useMemo(() => txnQ.data?.pages.flatMap((page) => page.transactions) ?? [], [txnQ.data]);
  // Not spread: that reads every field, so the page would draw again whenever a refresh starts or ends.
  return { txnQ, transactions, totals: txnQ.data?.pages[0]?.totals };
}

/** Whether the register on screen is loading or refreshing. */
export const useRegisterBusy = () => useIsFetching({ queryKey: [LEDGER, "transaction-search"], type: "active" }) > 0;

export type NewTransaction = Pick<Transaction, "id" | "accountId" | "amountCents" | "date" | "occurredAt" | "categoryId" | "payeeName" | "notes" | "transferAccountId"> & { tags?: string[] };

// A phone with no way home gets no answer at all. Sending again is safe, because the ID stays the same.
const CREATE_TIMEOUT_MS = 20_000;
const postTransaction = (body: NewTransaction, timeout = CREATE_TIMEOUT_MS) =>
  api.post<{ transaction: Transaction }>("/api/v1/transactions", body, timeout);

export const SAVED_DIFFERENTLY = "saved_differently";

/** Resolves only when the server holds this transaction as it is here, from this try or an earlier one. */
export async function createTransaction(body: NewTransaction, timeout?: number) {
  try {
    return await postTransaction(body, timeout);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409 && error.details?.code === "transaction_id_conflict")) throw error;
    // A lost response may hide a committed write. Only acknowledge the same draft.
    const { transaction } = await api.get<{ transaction: Transaction }>(`/api/v1/transactions/${body.id}`);
    const { tags = [], ...fields } = body;
    if (Object.entries(fields).some(([key, value]) => transaction[key as keyof typeof fields] !== value) || !sameTags(tags, transaction.tags)) {
      throw new ApiError("An earlier version was already saved. Check Activity before editing it.", 409, { code: SAVED_DIFFERENTLY });
    }
    return { transaction };
  }
}

export function useCreateTransaction(timeout?: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: NewTransaction) => createTransaction(body, timeout),
    onSuccess: () => { void invalidateLedger(client); },
  });
}

// The server's limit for one bulk update (server/src/routes/transactions.ts).
export const BULK_UPDATE_MAX = 200;

export const setCategory = ({ ids, categoryId }: { ids: string[]; categoryId: string | null }) => bulkUpdate(ids, { categoryId });

/** Each batch saves whole or not at all. Returns the ids the server did not confirm, why, and the change each batch saved. */
async function bulkUpdate(ids: string[], patch: { categoryId: string | null } | { addTags?: string[]; removeTags?: string[] }) {
  const failed: string[] = [], changeIds: number[] = [];
  let reason = "";
  for (let at = 0; at < ids.length; at += BULK_UPDATE_MAX) {
    const transactionIds = ids.slice(at, at + BULK_UPDATE_MAX);
    try {
      const { changeId } = await api.post<{ changeId?: number | null }>("/api/v1/transactions/bulk-update", { transactionIds, patch });
      if (changeId) changeIds.push(changeId);
    } catch (error) {
      failed.push(...transactionIds);
      reason = error instanceof Error ? error.message : "Could not save. Try again.";
    }
  }
  return { failed, reason, changeIds };
}

export function useBulkSetCategory() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: setCategory,
    onSettled: () => invalidateLedger(client),
  });
}

export function useBulkTag() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, ...patch }: { ids: string[]; addTags?: string[]; removeTags?: string[] }) => bulkUpdate(ids, patch),
    onSettled: () => invalidateLedger(client),
  });
}

interface TagMatching { search: string; count: number; addTags?: string[]; removeTags?: string[] }

/** Tags every transaction a search lists, in one change. Nothing is saved if their number is no longer `count`. */
export function useTagMatching() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ search, ...body }: TagMatching) => {
      const params = new URLSearchParams(search);
      const filters = Object.fromEntries([...new Set(params.keys())].map((key) => {
        const values = params.getAll(key);
        return [key, values.length > 1 ? values : values[0]];
      }));
      return api.post<{ changedCount: number; changeId: number | null }>("/api/v1/transactions/tag-matching", { filters, ...body });
    },
    onSettled: () => invalidateLedger(client),
  });
}

export function useUpdateTransaction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; patch: TransactionUpdate }) =>
      api.patch<{ transaction: Transaction }>(`/api/v1/transactions/${vars.id}`, vars.patch),
    // Show the row the server confirmed now. Totals keep the server's last figures until the refresh, which reads every loaded page.
    onSuccess: ({ transaction: saved }) => {
      const confirm = (rows: Transaction[]) => rows.map((row) => (row.id === saved.id ? saved : row));
      client.setQueriesData<InfiniteData<TransactionSearchResponse>>({ queryKey: [LEDGER, "transaction-search"] }, (data) => data && {
        ...data, pages: data.pages.map((page) => ({ ...page, transactions: confirm(page.transactions) })),
      });
      client.setQueriesData<OverviewResponse>({ queryKey: [LEDGER, "overview"] }, (data) => data && { ...data, recentActivity: confirm(data.recentActivity) });
      void invalidateLedger(client);
    },
  });
}

export function useDeleteTransaction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.del<{ deleted: boolean; id: string; removedIds: string[]; changeId: number | null }>(`/api/v1/transactions/${id}`),
    onSuccess: () => invalidateLedger(client),
  });
}

export interface AccountActivity { accountId: string; entries: number; spentCents: number }

/** Each account's spending in the window, from the server's own flow buckets. */
export const accountActivityQuery = (range: DateRange) =>
  queryOptions({
    queryKey: [LEDGER, "account-activity", range],
    queryFn: ({ signal }) => api.get<{ totals: AccountActivity[] }>(
      `/api/v1/transactions/search?${new URLSearchParams({ ...range, limit: "1", totals: "accounts" })}`, signal),
    select: (d) => d.totals,
  });

export const useAccountActivity = (range: DateRange | undefined) =>
  useQuery({ ...accountActivityQuery(range ?? { startDate: "", endDate: "" }), enabled: range !== undefined });
