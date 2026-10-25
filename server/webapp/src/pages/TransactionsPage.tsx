import { formatPeriodDate, formatPeriodRange } from "./overview/periodDates";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { CategoryPicker } from "@/components/CategoryPicker";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowLeft, CalendarClock, Download, FileUp, PencilLine, Receipt, Scale, SearchX } from "lucide-react";
import { toast } from "@/components/ui/toast";

import { cn } from "@/lib/utils";
import { fmtCents, fmtCentsSigned } from "@/lib/money";
import { METRIC_LABELS, parseActivityMetric } from "./overview/evidence";
import type { Account, Transaction, TransactionTag } from "@/lib/types";
import { useAccounts } from "@/api/accounts";
import { useHouseholdMonth } from "@/api/month";
import { useHouseholdToday } from "@/api/householdToday";
import { parseIsoDate, shiftMonth } from "@/lib/dates";
import { useCategories, useCategoryGroups } from "@/api/categories";
import { useUsers } from "@/api/users";
import type { CategorySuggestion } from "@/api/ai";
import { CategorySuggestionBatch, CategorySuggestionContext } from "@/components/CategorySuggestions";
import { useRecurringReport } from "@/api/reports_recurring";
import { useRecurrences, type Recurrence } from "@/api/recurrences";
import { ScheduleDialog, type ScheduleDraft } from "@/components/ScheduleDialog";
import { downloadTransactionsCsv, transactionQuery, transactionSearchPath, transactionExportPath, type RegisterTotals, useBulkSetCategory, useTransactionPages, useUncategorisedTransactions } from "@/api/transactions";
import { usePayees } from "@/api/payees";
import { useTags } from "@/api/tags";
import { useSignedIn } from "@/hooks/useSession";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { useUnreadCaptures } from "@/api/captures";
import { PageHeader } from "@/components/PageHeader";
import { BalanceEquation } from "@/components/BalanceEquation";
import { balanceIsOwed, isTrackingKind } from "@/components/shell/nav";
import { ReconcileDialog } from "./accounts/ReconcileDialog";
import { UpdateBalanceDialog } from "./accounts/UpdateBalanceDialog";
import { Panel } from "@/components/Panel";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { EmptyState, ErrorState } from "@/components/states";

import { FilterControls } from "./transactions/FilterControls";
import { UnreadCapturesLine } from "./transactions/UnreadCaptures";
import { TransactionDetailDialog, type UnsavedRowEdits } from "./transactions/TransactionDetailDialog";
import { RegisterList, type SelectionApi } from "./transactions/RegisterList";
import { RegisterTable } from "./transactions/RegisterTable";
import { uncategorizedNote } from "./transactions/registerFormat";
import {
  activeRangeScope,
  buildCategoryGroups,
  isCardPaymentGroup,
  parseRegisterUrlFilters,
  groupByDate,
  registerBlocks,
  isRangeKey,
  rangeToDates,
  MONEY_FLOW_LABELS,
  STATUS_LABELS,
  TYPE_LABELS,
  type MoneyFlow,
  type RangeKey,
  type TransactionStatus,
  type TransactionType,
} from "./transactions/filters";


export function TransactionsPage() {
  const connected = useSignedIn();
  const usersQ = useUsers(connected);
  const [categorySuggestions, setCategorySuggestions] = useState<CategorySuggestion[]>([]);
  const todayQ = useHouseholdToday(connected);
  const isMobile = useMediaQuery("(max-width: 639px)");
  const registerColumns = useMediaQuery("(min-width: 72rem)");

  const [searchParams, setSearchParams] = useSearchParams();
  const rawRange = searchParams.get("range");
  const rangeKey: RangeKey = isRangeKey(rawRange) ? rawRange : "month";
  const earlierMonth = todayQ.month && (rangeKey === "last-month" || rangeKey === "3m")
    ? shiftMonth(todayQ.month, rangeKey === "last-month" ? -1 : -2) : undefined;
  const previousMonthQ = useHouseholdMonth(earlierMonth, connected && Boolean(earlierMonth));
  useEffect(() => {
    if (rawRange !== "cycle" && !searchParams.has("period")) return;
    const next = new URLSearchParams(searchParams);
    if (rawRange === "cycle") next.set("range", "month");
    next.delete("period");
    setSearchParams(next, { replace: true });
  }, [rawRange, searchParams, setSearchParams]);
  const customStart = searchParams.get("start") ?? "";
  const customEnd = searchParams.get("end") ?? "";
  const registerFilters = useMemo(() => parseRegisterUrlFilters(searchParams), [searchParams]);
  const { accountIds, categoryIds, payeeNames, tagIds, statuses, types, searchInput } = registerFilters;
  const accountId = accountIds.length === 1 ? accountIds[0] : null;
  const rawMoneyFlow = searchParams.get("flow");
  const moneyFlow: MoneyFlow =
    rawMoneyFlow === "in" || rawMoneyFlow === "out" || rawMoneyFlow === "spend"
      ? rawMoneyFlow
      : "all";
  const uncategorizedOnly = searchParams.get("uncat") === "1";
  const metric = parseActivityMetric(searchParams.get("metric"));
  const excludedCategoryIds = searchParams.getAll("excludeCategory");
  const excludeUncategorised = searchParams.get("excludeUncat") === "1";
  const hasCategoryExclusions = excludedCategoryIds.length > 0 || excludeUncategorised;
  const scoped = accountId != null;

  function patchParams(mut: (p: URLSearchParams) => void, replace = false) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        mut(next);
        return next;
      },
      { replace },
    );
  }

  const setRange = (key: RangeKey) =>
    patchParams((p) => {
      if (key === "month") p.delete("range");
      else p.set("range", key);
      if (key !== "custom") {
        p.delete("start");
        p.delete("end");
      }
    });
  const setCustom = (which: "start" | "end", value: string) =>
    patchParams((p) => (value ? p.set(which, value) : p.delete(which)));
  const setAccounts = (ids: string[]) =>
    patchParams((p) => {
      if (ids.length === 0) p.delete("accounts");
      else p.set("accounts", ids.join(","));
    });
  const setMoneyFlow = (flow: MoneyFlow) =>
    patchParams((p) => (flow === "all" ? p.delete("flow") : p.set("flow", flow)));
  const toggleUncategorized = () =>
    patchParams((p) => (uncategorizedOnly ? p.delete("uncat") : p.set("uncat", "1")));

  const setRepeatedParam = (key: string, values: string[]) =>
    patchParams((p) => {
      p.delete(key);
      for (const value of values) p.append(key, value);
    });
  const setCategoryIds = (ids: string[]) => setRepeatedParam("category", ids);
  const setPayeeNames = (names: string[]) => setRepeatedParam("payee", names);
  const setTagIds = (ids: string[]) => setRepeatedParam("tag", ids);
  const setStatuses = (next: TransactionStatus[]) => setRepeatedParam("status", next);
  const setTypes = (next: TransactionType[]) => setRepeatedParam("type", next);
  const setSearchInput = (value: string) =>
    patchParams((p) => (value.trim() ? p.set("q", value) : p.delete("q")), true);

  const [search, setSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null);
  const [detailEdits, setDetailEdits] = useState<UnsavedRowEdits | null>(null);
  const [scheduleEdit, setScheduleEdit] = useState<{ schedule: Recurrence | null; draft?: ScheduleDraft } | null>(null);
  // A dialog that unmounts on close never runs its own focus restore.
  const detailOpener = useRef<HTMLElement | null>(null);
  const registerRef = useRef<HTMLDivElement>(null);
  const openTransactionDetails = useCallback((transaction: Transaction, unsaved?: UnsavedRowEdits) => {
    detailOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDetailEdits(unsaved ?? null);
    setSelectedTransaction(transaction);
  }, []);

  const registerUrl = searchParams.toString();
  const openedRequest = useRef<string | null>(null);
  useEffect(() => {
    setSelectedIds(new Set());
    setSelectedTransaction(null);
    openedRequest.current = null;
  }, [registerUrl]);

  // Run after the dialog has gone: while modal, the browser refuses focus behind it.
  useEffect(() => {
    if (selectedTransaction !== null) return;
    const opener = detailOpener.current;
    detailOpener.current = null;
    if (opener === registerRef.current) {
      const frame = requestAnimationFrame(() => opener?.focus());
      return () => cancelAnimationFrame(frame);
    }
    if (opener?.isConnected) opener.focus();
  }, [selectedTransaction]);

  const applyBulkCategory = (categoryId: string | null) => {
    const ids = [...selectedIds];
    const name = categoryName(categoryId) ?? "Uncategorised";
    bulkCategorise.mutate(
      { ids, categoryId },
      {
        onSuccess: () => {
          clearSelection();
          toast.add({ title: `Set ${ids.length} ${ids.length === 1 ? "transaction" : "transactions"} to ${name}`, type: "success" });
        },
        onError: (err) => toast.add({ title: err instanceof Error ? err.message : "Could not set the category. Try again.", type: "error" }),
      },
    );
  };
  const clearSelection = () => setSelectedIds(new Set());
  const hasActiveFilters =
    accountIds.length > 0 || categoryIds.length > 0 || payeeNames.length > 0 ||
    tagIds.length > 0 || statuses.length > 0 || types.length > 0 ||
    moneyFlow !== "all" || uncategorizedOnly || metric !== undefined || hasCategoryExclusions;
  const clearCriteria = () =>
    patchParams((p) => {
      for (const k of ["account", "accounts", "category", "payee", "tag", "status", "type", "flow"]) p.delete(k);
    });
  const clearFiltersAndSearch = () =>
    patchParams((p) => {
      for (const k of ["account", "accounts", "category", "payee", "tag", "status", "type", "flow", "uncat", "q", "metric", "excludeCategory", "excludeUncat"]) p.delete(k);
    });

  const bulkCategorise = useBulkSetCategory();
  const [exporting, setExporting] = useState(false);
  const toggleSelected = useCallback((id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    }), []);
  const setManySelected = useCallback((ids: string[], selected: boolean) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return next;
    }), []);
  const selection: SelectionApi = useMemo(() => ({
    isSelected: (id) => selectedIds.has(id),
    toggle: toggleSelected,
    setMany: setManySelected,
  }), [selectedIds, toggleSelected, setManySelected]);
  const householdDate = todayQ.today ? parseIsoDate(todayQ.today) : null;
  const range = useMemo(
    () => rangeToDates(rangeKey, customStart, customEnd, householdDate ?? new Date(2000, 0, 1), todayQ.data?.period, previousMonthQ.data, rangeKey === "3m" ? previousMonthQ.data?.startDate : undefined),
    [rangeKey, customStart, customEnd, todayQ.today, todayQ.data?.period, previousMonthQ.data],
  );
  const rangeReady = Boolean(householdDate) && ((rangeKey !== "last-month" && rangeKey !== "3m") || Boolean(previousMonthQ.data));
  const totalsFilters = useMemo(() => {
    const params = new URLSearchParams();
    for (const id of accountIds) params.append("accountId", id);
    for (const id of categoryIds) params.append("categoryId", id);
    for (const name of payeeNames) params.append("filterPayee", name);
    for (const status of statuses) params.append("filterStatus", status);
    for (const type of types) params.append("filterType", type);
    if (moneyFlow !== "all") params.set("filterFlow", moneyFlow);
    if (uncategorizedOnly) params.set("uncategorised", "true");
    for (const id of excludedCategoryIds) params.append("excludeCategoryId", id);
    if (excludeUncategorised) params.set("excludeUncategorised", "true");
    return params.toString();
  }, [searchParams]);
  const accountsQ = useAccounts(connected);
  const categoriesQ = useCategories(connected);
  const groupsQ = useCategoryGroups(connected);
  const txnQ = useTransactionPages(range, accountId ?? undefined, search, connected && rangeReady, tagIds, metric, totalsFilters);
  const uncategorisedQ = useUncategorisedTransactions(range, connected && rangeReady);
  const tagsQ = useTags(connected);
  const [payeeSearch, setPayeeSearch] = useState("");
  const [payeeQuery, setPayeeQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setPayeeQuery(payeeSearch), 250);
    return () => clearTimeout(t);
  }, [payeeSearch]);
  const payeesQ = usePayees(connected, payeeQuery);
  const accounts = accountsQ.data ?? [];
  const activeAccounts = useMemo(
    () => accounts.filter((a) => !a.archived).sort((a, b) => a.sortOrder - b.sortOrder),
    [accounts],
  );
  const categoryGroups = useMemo(
    () => buildCategoryGroups(categoriesQ.data ?? [], groupsQ.data ?? []),
    [categoriesQ.data, groupsQ.data],
  );
  const accountName = useMemo(() => {
    const map = new Map(accounts.map((a) => [a.id, a.name]));
    return (id: string) => map.get(id) ?? "";
  }, [accounts]);
  const accountCurrency = useMemo(() => {
    const map = new Map(accounts.map((a) => [a.id, a.currencyCode]));
    return (id: string) => map.get(id) ?? null;
  }, [accounts]);
  const filterByTag = useCallback((tag: TransactionTag) => setSearchParams((prev) => {
    const next = new URLSearchParams(prev);
    next.delete("tag");
    next.append("tag", tag.id);
    return next;
  }), [setSearchParams]);
  const categoryName = useMemo(() => {
    // A card payment envelope is a budget line, not a spending category.
    const envelopeGroups = new Set((groupsQ.data ?? []).filter((g) => isCardPaymentGroup(g.name)).map((g) => g.id));
    const map = new Map(
      (categoriesQ.data ?? []).map((c) => [c.id, c.groupId && envelopeGroups.has(c.groupId) ? `Card payment · ${c.name}` : c.name]),
    );
    return (id: string | null) => (id ? (map.get(id) ?? "Uncategorised") : null);
  }, [categoriesQ.data, groupsQ.data]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      await downloadTransactionsCsv(transactionExportPath(range, accountId ?? undefined, search, tagIds, metric, totalsFilters));
    } catch (err) {
      toast.add({ title: "Could not export CSV", description: err instanceof Error ? err.message : undefined, type: "error" });
    } finally {
      setExporting(false);
    }
  };

  const rows = txnQ.transactions;
  // The window resets per query: a revisited query keeps its cached pages but shows its first 200 rows again.
  // Key it on the query the rows come from, not the URL, which runs ahead of the debounced search.
  const rowsKey = JSON.stringify([range, accountId, search, tagIds, metric, totalsFilters]);
  const [rowWindow, setRowWindow] = useState({ key: rowsKey, count: 200 });
  if (rowWindow.key !== rowsKey) setRowWindow({ key: rowsKey, count: 200 });
  const visibleCount = rowWindow.key === rowsKey ? rowWindow.count : 200;
  const visibleRows = useMemo(() => rows.slice(0, visibleCount), [rows, visibleCount]);
  const showMore = () => {
    setRowWindow({ key: rowsKey, count: visibleCount + 200 });
    if (rows.length < visibleCount + 200 && txnQ.hasNextPage) void txnQ.fetchNextPage();
  };
  const requestedTransaction = searchParams.get("transaction");
  const detailQ = useQuery({ ...transactionQuery(requestedTransaction, connected), retry: false });
  useEffect(() => {
    if (detailQ.data && requestedTransaction && openedRequest.current !== registerUrl) {
      openedRequest.current = registerUrl;
      setDetailEdits(null);
      setSelectedTransaction(detailQ.data.transaction);
    }
  }, [detailQ.data, requestedTransaction, registerUrl]);
  const missingTransaction = detailQ.error instanceof ApiError && detailQ.error.status === 404;
  const showEconomicFigures = !scoped && !metric;

  const economic = useQueries({ queries: ["income", "spending", "refunds"].map((figure) => ({
    queryKey: ["summary", "activity", range, search, tagIds, totalsFilters, figure],
    enabled: connected && rangeReady && !scoped && !metric,
    queryFn: () => {
      const path = new URL(transactionSearchPath(range, undefined, search, undefined, tagIds, figure, totalsFilters), "https://worthnook.invalid");
      path.searchParams.set("limit", "1");
      return api.get<{ totals: RegisterTotals }>(`${path.pathname}${path.search}`);
    },
  })) });
  const [income, spending, refunds] = economic.map((query) => query.data?.totals.metricCents);
  const economicFigures = !metric && !scoped && income != null && spending != null && refunds != null && economic.every((query) => !query.isError)
    ? { income, spending, refunds, net: income - spending } : null;
  const economicFailed = economic.some((query) => query.isError);

  const tagChoices = useMemo(
    () => [...(tagsQ.data ?? [])]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((tag) => ({ id: tag.id, label: tag.name })),
    [tagsQ.data],
  );
  const operationalTags = useMemo(
    () => (tagsQ.data ?? []).filter((tag) => /^(to be expensed|claimed|owner(?:\s*[:\-]|\b))/i.test(tag.name)),
    [tagsQ.data],
  );
  // A chosen payee stays listed so it can be cleared, whatever the search returned.
  const payees = useMemo(
    () => [...new Set([...payeeNames, ...(payeesQ.data ?? []).map((payee) => payee.name)])]
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ id: name, label: name })),
    [payeesQ.data, payeeNames],
  );
  const dayNets = txnQ.totals?.groupNets;
  const blocks = useMemo(() => registerBlocks(groupByDate(visibleRows, dayNets), txnQ.totals?.monthNets, dayNets), [visibleRows, dayNets, txnQ.totals?.monthNets]);

  const scopedAccount = scoped ? accounts.find((a) => a.id === accountId) : undefined;
  // A tracking account takes no ordinary rows, so an empty register is not a filter result.
  const onlyTracking = accountIds.length > 0 && accountIds.every((id) => {
    const account = accounts.find((a) => a.id === id);
    return account != null && isTrackingKind(account.kind);
  });
  const navigate = useNavigate();
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [balanceOpen, setBalanceOpen] = useState(false);

  const rangeScope = useMemo(() => activeRangeScope(rangeKey, range), [rangeKey, range]);

  const uncategorizedCount = txnQ.totals?.uncategorizedCount ?? 0;
  const visibleIds = new Set(rows.map((row) => row.id));
  const suggestibleIds = (uncategorisedQ.data ?? []).map((row) => row.id).filter((id) => visibleIds.has(id));

  const activeCount =
    (rangeKey !== "month" ? 1 : 0) +
    (accountIds.length > 0 ? 1 : 0) +
    (categoryIds.length > 0 ? 1 : 0) +
    (payeeNames.length > 0 ? 1 : 0) +
    (tagIds.length > 0 ? 1 : 0) +
    (statuses.length > 0 ? 1 : 0) +
    (types.length > 0 ? 1 : 0) +
    (moneyFlow !== "all" ? 1 : 0) +
    (uncategorizedOnly ? 1 : 0) +
    (metric ? 1 : 0) +
    (hasCategoryExclusions ? 1 : 0) +
    (search.trim() ? 1 : 0);

  // Upcoming shows only in the unfiltered month view and never counts toward totals.
  const showUpcoming = activeCount === 0;
  const capturesQ = useUnreadCaptures(connected);
  const upcomingQ = useRecurringReport(todayQ.today ?? "", connected && showUpcoming && Boolean(todayQ.today));
  const upcoming = showUpcoming ? (upcomingQ.data?.upcoming ?? []) : [];
  const recurrencesQ = useRecurrences(connected && upcoming.length > 0);
  const openSchedule = (recurrenceId: string) => {
    const schedule = recurrencesQ.data?.find((row) => row.id === recurrenceId);
    if (schedule) setScheduleEdit({ schedule });
    else toast.add({ title: "Schedule not loaded. Try again.", type: "error" });
  };


  const controlProps = {
    rangeKey,
    customStart,
    customEnd,
    accountIds,
    categoryIds,
    payeeNames,
    tagIds,
    statuses,
    types,
    moneyFlow,
    uncategorizedOnly,
    search: searchInput,
    accounts: activeAccounts.map((account) => ({ id: account.id, label: account.name })),
    categoryGroups,
    showAccount: true,
    uncategorizedCount,
    onRange: setRange,
    onCustom: setCustom,
    payees,
    tags: tagChoices,
    onAccounts: setAccounts,
    onCategories: setCategoryIds,
    onPayees: setPayeeNames,
    onPayeeSearch: setPayeeSearch,
    onTags: setTagIds,
    onStatuses: setStatuses,
    onTypes: setTypes,
    onMoneyFlow: setMoneyFlow,
    onToggleUncategorized: toggleUncategorized,
    onSearch: setSearchInput,
    onClearCriteria: clearCriteria,
  };

  return (
    <>
      <PageHeader workflow="activity"
        title={scopedAccount?.name ?? "Activity"}
        actions={
          <>
            {scoped ? (
              <Link to="/accounts" className={buttonVariants({ variant: "ghost", size: "sm" })}>
                <ArrowLeft data-icon="inline-start" aria-hidden="true" />
                All accounts
              </Link>
            ) : null}
            <Button variant="ghost" size="sm"
              onClick={() => setScheduleEdit({ schedule: null, draft: scopedAccount ? { accountId: scopedAccount.id } : undefined })}>
              <CalendarClock data-icon="inline-start" aria-hidden="true" />
              Add schedule
            </Button>
            <Link to={scoped ? `/import?account=${encodeURIComponent(accountId)}` : "/import"}
              className={buttonVariants({ variant: scoped ? "secondary" : "ghost", size: "sm" })}>
              <FileUp data-icon="inline-start" aria-hidden="true" />
              Upload statement
            </Link>
            {scopedAccount ? isTrackingKind(scopedAccount.kind) ? (
              <Button size="sm" onClick={() => setBalanceOpen(true)}>
                <PencilLine data-icon="inline-start" aria-hidden="true" />
                Update balance
              </Button>
            ) : (
              <Button size="sm" onClick={() => setReconcileOpen(true)}>
                <Scale data-icon="inline-start" aria-hidden="true" />
                Reconcile
              </Button>
            ) : null}
          </>
        }
      />
      {/* The bank-message line sits above the toolbar, so the body waits for it rather than pushing everything down. */}
      {capturesQ.isLoading ? <RegisterSkeleton /> : <div className="grid min-w-0 gap-4">
      <UnreadCapturesLine enabled={connected} />
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <FilterControls {...controlProps} layout={isMobile ? "mobile" : "bar"} />
          </div>
          {isMobile ? (
            <Button variant="ghost" size="icon-sm" aria-label="Export CSV" title="Export CSV"
              disabled={exporting || !rangeReady} onClick={() => void exportCsv()}>
              <Download aria-hidden />
            </Button>
          ) : (
            <Button variant="ghost" size="sm" disabled={exporting || !rangeReady} onClick={() => void exportCsv()}>
              <Download data-icon="inline-start" aria-hidden />
              Export CSV
            </Button>
          )}
        </div>
        {operationalTags.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2" aria-label="Saved tag views">
            {operationalTags.map((tag) => {
              const pressed = tagIds.length === 1 && tagIds[0] === tag.id;
              return (
                <Button
                  key={tag.id}
                  variant={pressed ? "secondary" : "outline"}
                  size="xs"
                  aria-pressed={pressed}
                  onClick={() => setTagIds(pressed ? [] : [tag.id])}
                >
                  {tag.name}
                </Button>
              );
            })}
          </div>
        ) : null}
      </div>

      <ActiveFilters
        accountIds={accountIds}
        categoryIds={categoryIds}
        payeeNames={payeeNames}
        tagIds={tagIds}
        statuses={statuses}
        types={types}
        moneyFlow={moneyFlow}
        uncategorizedOnly={uncategorizedOnly}
        accounts={activeAccounts}
        categoryGroups={categoryGroups}
        tags={tagChoices}
        onAccounts={setAccounts}
        onCategories={setCategoryIds}
        onPayees={setPayeeNames}
        onTags={setTagIds}
        onStatuses={setStatuses}
        onTypes={setTypes}
        onMoneyFlow={setMoneyFlow}
        onToggleUncategorized={toggleUncategorized}
      />

      {hasCategoryExclusions ? (
        <p className="text-sm text-muted-foreground">
          Excluding {excludedCategoryIds.map((id) => categoryName(id) ?? id).join(", ")}
          {excludeUncategorised ? `${excludedCategoryIds.length ? ", " : ""}Uncategorised` : ""}.{" "}
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={() => patchParams((p) => { p.delete("excludeCategory"); p.delete("excludeUncat"); })}
          >
            Include all categories
          </Button>
        </p>
      ) : null}

      {metric ? (
        <Alert aria-label="Overview evidence">
          <AlertTitle>
            {METRIC_LABELS[metric]}{" · "}
            {txnQ.isError ? "Could not load this figure" : !txnQ.totals ? "Loading…" : (
              <b className="tabular-nums">{txnQ.totals.metricCents === null ? "Unavailable" : fmtCents(txnQ.totals.metricCents)}</b>
            )}
          </AlertTitle>
          <AlertDescription>
            <p>
              Transactions in this figure, {range.startDate} to {range.endDate}. Adjustments
              are not counted.
            </p>
            <Button
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => patchParams((p) => p.delete("metric"))}
            >
              Show all transactions
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {scopedAccount ? <AccountBalance account={scopedAccount} /> : null}
      {txnQ.isError ? null : <RegisterStats
        economic={economicFigures}
        economicPending={showEconomicFigures && !economicFigures && !economicFailed}
        showMovement={scoped}
        totals={txnQ.totals}
        uncategorizedCount={uncategorizedCount}
      />}
      {showEconomicFigures && !economicFigures && economicFailed ? (
        <Alert variant="destructive">
          <AlertTitle>Financial figures are unavailable.</AlertTitle>
          <AlertDescription><Button variant="outline" size="sm" disabled={economic.some((query) => query.isFetching)}
            onClick={() => { for (const query of economic) void query.refetch(); }}>Retry</Button></AlertDescription>
        </Alert>
      ) : null}
      {requestedTransaction && !selectedTransaction ? (
        <Alert role={detailQ.isError ? "alert" : "status"} variant={detailQ.isError ? "destructive" : "default"}>
          <AlertTitle>{detailQ.isError
            ? missingTransaction ? "This transaction no longer exists." : "Could not load this transaction."
            : "Loading transaction…"}</AlertTitle>
          <AlertDescription className="flex gap-2">
            {detailQ.isError && !missingTransaction ? <Button variant="outline" size="sm" disabled={detailQ.isFetching}
              onClick={() => void detailQ.refetch()}>Retry</Button> : null}
            <Button variant="ghost" size="sm" onClick={() => patchParams((params) => params.delete("transaction"), true)}>Dismiss</Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {usersQ.aiEnabled && suggestibleIds.length > 0 && !txnQ.isError ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Uncategorised transactions</span>
          <CategorySuggestionBatch ids={suggestibleIds} suggestions={categorySuggestions}
            onSuggestions={setCategorySuggestions} categoryName={categoryName} />
        </div>
      ) : null}

      {selectedIds.size > 0 ? (
        <div role="region" aria-label="Selected transactions" className="pointer-events-none sticky bottom-6 z-30 order-last flex justify-center px-2">
          <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border bg-popover px-3 py-2 shadow-lg">
            <span className="text-sm font-medium tabular-nums">{selectedIds.size} selected</span>
            <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>
              Cancel
            </Button>
            <CategoryPicker value={null} groups={categoryGroups} onChange={applyBulkCategory}
              label="Categorise" disabled={bulkCategorise.isPending}
              trigger={<Button type="button" size="sm" variant="outline" />} />
          </div>
        </div>
      ) : null}

      {searchInput.trim() ? (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="status" aria-label="Search scope">
          <span className="font-medium tabular-nums">
            {searchInput.trim() !== search.trim() || (!txnQ.totals && !txnQ.isError)
              ? "Searching…"
              : !txnQ.totals ? "Search unavailable"
                : `${txnQ.totals.entryCount} ${txnQ.totals.entryCount === 1 ? "match" : "matches"}`}
          </span>
          <span className="text-muted-foreground" aria-hidden="true">·</span>
          <span className="text-muted-foreground">{rangeScope.label}</span>
          <span className="tabular-nums text-muted-foreground">{rangeScope.detail}</span>
          {rangeScope.unbounded ? null : (
            <Button type="button" variant="outline" size="sm" onClick={() => setRange("all")}>
              Search all history
            </Button>
          )}
        </div>
      ) : null}

      {rangeReady && rangeKey !== "all" ? <p className="text-sm text-muted-foreground" data-slot="activity-month-range">
        {formatPeriodRange(range.startDate, rangeKey === "month" ? todayQ.data?.period.cycleEnd ?? range.endDate : range.endDate)}
        {rangeKey === "month" ? ` · Through ${formatPeriodDate(range.endDate)}` : ""}
      </p> : null}

      {txnQ.isFetchNextPageError ? (
        <Alert variant="destructive">
          <AlertTitle>Some transactions did not load.</AlertTitle>
          <AlertDescription><Button variant="outline" size="sm" disabled={txnQ.isFetchingNextPage}
            onClick={() => void txnQ.fetchNextPage()}>Retry</Button></AlertDescription>
        </Alert>
      ) : null}

      <div ref={registerRef} role="region" aria-label="Activity register" tabIndex={-1} className="min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {todayQ.isError ? (
          <ErrorState message={todayQ.error?.message} onRetry={() => void todayQ.refetch()} />
        ) : (rangeKey === "last-month" || rangeKey === "3m") && previousMonthQ.isError && !previousMonthQ.data ? (
          <ErrorState message={previousMonthQ.error.message} onRetry={() => void previousMonthQ.refetch()} />
        ) : !rangeReady ? (
          <RegisterSkeleton />
        ) : txnQ.isError && !txnQ.isFetchNextPageError ? (
          <ErrorState message={txnQ.error?.message} onRetry={() => void txnQ.refetch()} />
        ) : txnQ.isLoading || (showUpcoming && upcomingQ.isLoading) ? (
          <RegisterSkeleton />
        ) : rows.length === 0 && upcoming.length === 0 && onlyTracking ? (
          <EmptyState
            icon={Receipt}
            title={accountIds.length === 1 ? "A tracking account holds one balance. It has no transactions." : "Tracking accounts hold one balance. They have no transactions."}
            hint={scopedAccount ? "To change it, update the balance." : "To change them, update each balance on the Accounts page."}
            action={scopedAccount
              ? { label: "Update balance", onClick: () => setBalanceOpen(true) }
              : { label: "Open Accounts", onClick: () => void navigate("/accounts") }}
          />
        ) : rows.length === 0 && upcoming.length === 0 ? (
          <EmptyState
            icon={searchInput.trim() || hasActiveFilters ? SearchX : Receipt}
            title={
              searchInput.trim()
                ? `No matches for "${searchInput.trim()}"`
                : hasActiveFilters
                  ? "No transactions match the filters."
                  : "No transactions yet."
            }
            hint={
              searchInput.trim() || hasActiveFilters
                ? "Clear the filters and search to see all transactions."
                : "Press N to log an expense, or upload a statement."
            }
            action={
              searchInput.trim() || hasActiveFilters
                ? { label: "Clear filters", onClick: clearFiltersAndSearch }
                : undefined
            }
          />
        ) : (
          <CategorySuggestionContext.Provider value={{
            suggestions: usersQ.aiEnabled ? categorySuggestions.filter((suggestion) => suggestibleIds.includes(suggestion.transactionId)) : [],
            remove: (id) => setCategorySuggestions((current) => current.filter((item) => item.transactionId !== id)),
          }}>
          {registerColumns ? <RegisterTable
            blocks={blocks}
            categoryGroups={categoryGroups}
            categoryName={categoryName}
            accountName={accountName}
            accountCurrency={accountCurrency}
            showAccount={!scoped}
            entryCount={visibleRows.length}
            upcoming={upcoming}
            selection={selection}
            onTransactionDetails={openTransactionDetails}
            onUpcomingDetails={openSchedule}
            onTagFilter={filterByTag}
          /> : <RegisterList
            blocks={blocks}
            categoryGroups={categoryGroups}
            categoryName={categoryName}
            accountName={accountName}
            accountCurrency={accountCurrency}
            showAccount={!scoped}
            entryCount={visibleRows.length}
            upcoming={upcoming}
            selection={selection}
            onTransactionDetails={openTransactionDetails}
            onUpcomingDetails={openSchedule}
            onTagFilter={filterByTag}
          />}
          </CategorySuggestionContext.Provider>
        )}
        {(visibleRows.length < rows.length || txnQ.hasNextPage) && !txnQ.isFetchNextPageError ? (
          <div className="flex flex-wrap items-center justify-center gap-3 py-4">
            <span className="text-sm text-muted-foreground" role="status">Showing {visibleRows.length} of {txnQ.totals?.entryCount ?? rows.length} entries</span>
            <Button variant="outline" disabled={txnQ.isFetchingNextPage} onClick={showMore}>
              {txnQ.isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          </div>
        ) : null}
      </div>
      </div>}

      {scopedAccount ? <ReconcileDialog open={reconcileOpen} onOpenChange={setReconcileOpen}
        account={{ id: scopedAccount.id, name: scopedAccount.name }} /> : null}
      {scopedAccount && balanceOpen ? <UpdateBalanceDialog key={scopedAccount.id} account={scopedAccount}
        onClose={() => setBalanceOpen(false)} /> : null}
      <TransactionDetailDialog
        transaction={selectedTransaction}
        unsaved={detailEdits}
        accounts={accounts}
        categories={categoriesQ.data ?? []}
        tags={tagsQ.data ?? []}
        open={selectedTransaction !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedTransaction(null);
            setDetailEdits(null);
            if (requestedTransaction) patchParams((params) => params.delete("transaction"), true);
          }
        }}
        onDeleted={() => {
          clearSelection();
          detailOpener.current = registerRef.current;
        }}
        onRepeat={(transaction) => {
          setSelectedTransaction(null);
          if (requestedTransaction) patchParams((params) => params.delete("transaction"), true);
          setScheduleEdit({ schedule: null, draft: {
            accountId: transaction.accountId, categoryId: transaction.categoryId, payeeName: transaction.payeeName,
            amountCents: transaction.amountCents, notes: transaction.notes,
          } });
        }}
      />
      {scheduleEdit ? <ScheduleDialog schedule={scheduleEdit.schedule} draft={scheduleEdit.draft} onClose={() => setScheduleEdit(null)} /> : null}
    </>
  );
}

function amountTone(cents: number): string | undefined {
  if (cents > 0) return "text-positive";
  return undefined;
}

/** Cleared + Uncleared = Working, all server figures. A card below zero is normal, so only cash turns red. */
function AccountBalance({ account }: { account: Account }) {
  const working = account.balanceCents;
  return (
    <BalanceEquation size="stat" label={`${account.name} balance`}
      terms={[
        { label: "Cleared", cents: account.clearedBalanceCents },
        { label: "Uncleared", cents: account.unclearedBalanceCents, operator: "+" },
      ]}
      result={{ label: "Working balance", cents: working,
        tone: working < 0 && !balanceIsOwed(account.kind) ? "text-destructive" : undefined }} />
  );
}

/** Each figure keeps its cell while it loads, so the register below never moves. */
function RegisterStats({
  economic,
  economicPending,
  showMovement,
  totals,
  uncategorizedCount,
}: {
  economic: { income: number; spending: number; refunds: number; net: number } | null;
  economicPending: boolean;
  showMovement: boolean;
  totals: RegisterTotals | undefined;
  uncategorizedCount: number;
}) {
  if (showMovement && !economic) {
    if (!totals) return <p role="status" className="h-5 text-sm text-muted-foreground">Loading totals…</p>;
    const entries = `${totals.entryCount} ${totals.entryCount === 1 ? "transaction" : "transactions"}, ${uncategorizedCount > 0 ? uncategorizedNote(uncategorizedCount) : "all categorised"}`;
    return (
      <section aria-label="Register totals" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <span>Money in <span className={cn("tabular-nums text-foreground", amountTone(totals.inflowCents))}>{fmtCents(totals.inflowCents)}</span></span>
        <span aria-hidden="true">·</span>
        <span>Money out <span className="tabular-nums text-foreground">{fmtCents(Math.abs(totals.outflowCents))}</span></span>
        <span aria-hidden="true">·</span>
        <span>Net <span className={cn("tabular-nums text-foreground", amountTone(totals.netCents))}>{fmtCentsSigned(totals.netCents)}</span></span>
        <span aria-hidden="true">·</span>
        <span>{entries}</span>
      </section>
    );
  }
  return (
    <section className="grid grid-cols-2 gap-x-6 gap-y-3 sm:flex sm:flex-wrap sm:items-baseline sm:gap-x-10" aria-label="Register totals" aria-busy={!totals || economicPending || undefined}>
      {economic ? <>
        <RegisterStat label="Income" value={fmtCents(economic.income)} tone={amountTone(economic.income)} />
        <RegisterStat label="Spending" value={fmtCents(economic.spending)} />
        <RegisterStat label="Refunds" value={fmtCents(economic.refunds)} />
        <RegisterStat label="Net" value={fmtCentsSigned(economic.net)} tone={amountTone(economic.net)} />
      </> : economicPending ? ["Income", "Spending", "Refunds", "Net"].map((label) => <RegisterStat key={label} label={label} value={null} />) : null}
      <RegisterStat
        label="Transactions"
        value={totals ? String(totals.entryCount) : null}
        note={totals ? uncategorizedCount > 0 ? uncategorizedNote(uncategorizedCount) : "all categorised" : undefined}
      />
    </section>
  );
}

function ActiveFilters({
  accountIds, categoryIds, payeeNames, tagIds, statuses, types, moneyFlow, uncategorizedOnly,
  accounts, categoryGroups, tags, onAccounts, onCategories, onPayees, onTags, onStatuses, onTypes, onMoneyFlow, onToggleUncategorized,
}: {
  accountIds: string[]; categoryIds: string[]; payeeNames: string[]; tagIds: string[]; statuses: TransactionStatus[]; types: TransactionType[];
  moneyFlow: MoneyFlow; uncategorizedOnly: boolean; accounts: Account[]; categoryGroups: ReturnType<typeof buildCategoryGroups>; tags: Array<{ id: string; label: string }>;
  onAccounts: (ids: string[]) => void; onCategories: (ids: string[]) => void; onPayees: (names: string[]) => void;
  onTags: (ids: string[]) => void;
  onStatuses: (statuses: TransactionStatus[]) => void; onTypes: (types: TransactionType[]) => void;
  onMoneyFlow: (flow: MoneyFlow) => void; onToggleUncategorized: () => void;
}) {
  const accountNames = new Map(accounts.map((account) => [account.id, account.name]));
  const categoryNames = new Map(categoryGroups.flatMap((group) => group.categories).map((category) => [category.id, category.name]));
  const tagNames = new Map(tags.map((tag) => [tag.id, tag.label]));
  const chips: Array<{ key: string; label: string; remove: () => void }> = [
    ...accountIds.map((id) => ({ key: `account-${id}`, label: `Account: ${accountNames.get(id) ?? id}`, remove: () => onAccounts(accountIds.filter((value) => value !== id)) })),
    ...categoryIds.map((id) => ({ key: `category-${id}`, label: `Category: ${categoryNames.get(id) ?? id}`, remove: () => onCategories(categoryIds.filter((value) => value !== id)) })),
    ...payeeNames.map((name) => ({ key: `payee-${name}`, label: `Payee: ${name}`, remove: () => onPayees(payeeNames.filter((value) => value !== name)) })),
    ...tagIds.map((id) => ({ key: `tag-${id}`, label: `Tag: ${tagNames.get(id) ?? id}`, remove: () => onTags(tagIds.filter((value) => value !== id)) })),
    ...statuses.map((status) => ({ key: `status-${status}`, label: `Status: ${STATUS_LABELS[status]}`, remove: () => onStatuses(statuses.filter((value) => value !== status)) })),
    ...types.map((type) => ({ key: `type-${type}`, label: `Type: ${TYPE_LABELS[type]}`, remove: () => onTypes(types.filter((value) => value !== type)) })),
  ];
  if (moneyFlow !== "all") chips.push({ key: "flow", label: `Money flow: ${MONEY_FLOW_LABELS[moneyFlow]}`, remove: () => onMoneyFlow("all") });
  if (uncategorizedOnly) chips.push({ key: "uncategorized", label: "Uncategorised", remove: onToggleUncategorized });
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Active filters">
      <span className="text-muted-foreground">Showing</span>
      {chips.map((chip) => (
        <Button key={chip.key} variant="secondary" size="xs" onClick={chip.remove}>
          {chip.label}
          <span aria-hidden>×</span>
          <span className="sr-only">Remove {chip.label} filter</span>
        </Button>
      ))}
    </div>
  );
}

function RegisterStat({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: string | null;
  note?: string;
  tone?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="eyebrow">{label}</span>
      <span className="flex items-baseline gap-1.5">
        <span className={cn("text-lg font-medium tabular-nums sm:text-xl", tone)}>{value ?? <Skeleton className="inline-block h-[0.75em] w-20 align-baseline" />}</span>
        {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
      </span>
    </div>
  );
}

function RegisterSkeleton() {
  return (
    <Panel title="Register">
      <div role="status" aria-label="Loading activity" aria-busy="true" className="flex flex-col gap-px">
        {Array.from({ length: 10 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    </Panel>
  );
}
