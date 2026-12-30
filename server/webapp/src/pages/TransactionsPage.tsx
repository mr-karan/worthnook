import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, Receipt, SearchX } from "lucide-react";

import { useAccounts } from "@/api/accounts";
import { useBootstrap, useHouseholdMonth } from "@/api/ledger";
import { useMembers } from "@/api/household";
import { usePayees } from "@/api/payees";
import { useTags } from "@/api/tags";
import { type RegisterTotals, selectableSearch, useBulkSetCategory, useRegisterBusy, useSearchCount, useTransaction, useTransactionPages } from "@/api/transactions";
import { BalanceEquation } from "@/components/BalanceEquation";
import { CategoryPicker } from "@/components/CategoryPicker";
import { PageHeader } from "@/components/PageHeader";
import { Panel } from "@/components/Panel";
import { UpcomingBalance } from "@/components/accounts/UpcomingBalance";
import { balanceIsOwed } from "@/components/shell/nav";
import { useShellActions } from "@/components/shell/shellActions";
import { EmptyState, ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useBulkDone } from "@/undo/useBulkDone";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { focusOn, nearest } from "@/lib/keepFocus";
import { isIsoDate, parseIsoDate, shiftMonth } from "@/lib/dates";
import { fmtCents } from "@/lib/money";
import type { Account, Transaction } from "@/lib/types";
import type { ReportFilters } from "@/api/savedReports";
import { cn } from "cn";
import { METRIC_LABELS, parseActivityMetric } from "./overview/evidence";
import { formatOpenRange, formatPeriodDate, formatPeriodRange } from "./overview/periodDates";
import { BulkActions } from "./transactions/BulkActions";
import { FilterControls } from "./transactions/FilterControls";
import {
  activeRangeScope,
  buildCategoryGroups,
  groupByDate,
  isCardPaymentGroup,
  isRangeKey,
  MONEY_FLOW_LABELS,
  parseRegisterUrlFilters,
  rangeEnds,
  rangeToDates,
  registerBlocks,
  STATUS_LABELS,
  TYPE_LABELS,
  type MoneyFlow,
  type RangeKey,
  type TransactionStatus,
  type TransactionType,
} from "./transactions/filters";
import { RegisterList, type SelectionApi } from "./transactions/RegisterList";
import { EditReport, SaveReport } from "./transactions/SaveReport";
import { RegisterTable } from "./transactions/RegisterTable";
import { TagSelected } from "./transactions/TagSelected";
import { uncategorizedNote } from "./transactions/registerFormat";
import { TransactionDetailDialog, type UnsavedRowEdits } from "./transactions/TransactionDetailDialog";

export function TransactionsPage() {
  const { openLogExpense } = useShellActions();
  const boot = useBootstrap();
  const isMobile = useMediaQuery("(max-width: 639px)");
  const registerColumns = useMediaQuery("(min-width: 72rem)");

  const [searchParams, setSearchParams] = useSearchParams();
  const rawRange = searchParams.get("range");
  const rangeKey: RangeKey = isRangeKey(rawRange) ? rawRange : "month";
  const currentMonth = boot.data?.month;
  const earlierMonth = currentMonth && (rangeKey === "last-month" || rangeKey === "3m")
    ? shiftMonth(currentMonth, rangeKey === "last-month" ? -1 : -2) : undefined;
  const previousMonthQ = useHouseholdMonth(earlierMonth);
  const customDate = (key: string) => { const date = searchParams.get(key) ?? ""; return isIsoDate(date) ? date : ""; };
  const customStart = customDate("start");
  const customEnd = customDate("end");
  const { accountIds, categoryIds, exceptCategoryIds, payeeNames, tags, exceptTags, createdBy, statuses, types, searchInput: search } = useMemo(() => parseRegisterUrlFilters(searchParams), [searchParams]);
  const accountId = accountIds.length === 1 ? accountIds[0] : null;
  const rawMoneyFlow = searchParams.get("flow");
  const moneyFlow: MoneyFlow = rawMoneyFlow === "in" || rawMoneyFlow === "out" || rawMoneyFlow === "spend" ? rawMoneyFlow : "all";
  const uncategorizedOnly = searchParams.get("uncat") === "1";
  const metric = parseActivityMetric(searchParams.get("metric"));
  const scoped = accountId != null;

  function patchParams(mut: (p: URLSearchParams) => void, replace = false) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      mut(next);
      return next;
    }, { replace });
  }
  const badDates = boot.isSuccess && ((rawRange !== null && !isRangeKey(rawRange)) || ["start", "end"].some((key) => searchParams.get(key) && !customDate(key)));
  useEffect(() => {
    if (!badDates) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (!isRangeKey(next.get("range"))) next.delete("range");
      for (const key of ["start", "end"]) if (!isIsoDate(next.get(key) ?? "")) next.delete(key);
      return next;
    }, { replace: true });
    toast.add({ title: "The dates in this link are not valid, so they were left out." });
  }, [badDates, setSearchParams]);
  const setRange = (key: RangeKey) => patchParams((p) => {
    if (key === "month") p.delete("range");
    else p.set("range", key);
    if (key !== "custom") { p.delete("start"); p.delete("end"); }
  });
  const setRepeatedParam = (key: string, values: string[]) => patchParams((p) => {
    p.delete(key);
    for (const value of values) p.append(key, value);
  });
  const setAccounts = (ids: string[]) => patchParams((p) => (ids.length === 0 ? p.delete("accounts") : p.set("accounts", ids.join(","))));
  const setMoneyFlow = (flow: MoneyFlow) => patchParams((p) => (flow === "all" ? p.delete("flow") : p.set("flow", flow)));
  const toggleUncategorized = () => patchParams((p) => (uncategorizedOnly ? p.delete("uncat") : p.set("uncat", "1")));
  const setCategoryIds = (ids: string[]) => setRepeatedParam("category", ids);
  const setExceptCategoryIds = (ids: string[]) => setRepeatedParam("except", ids);
  const setPayeeNames = (names: string[]) => setRepeatedParam("payee", names);
  const setTags = (next: string[]) => setRepeatedParam("tag", next);
  const setExceptTags = (next: string[]) => setRepeatedParam("exceptTag", next);
  const setCreatedBy = (ids: string[]) => setRepeatedParam("by", ids);
  const setStatuses = (next: TransactionStatus[]) => setRepeatedParam("status", next);
  const setTypes = (next: TransactionType[]) => setRepeatedParam("type", next);
  const clearCriteria = () => patchParams((p) => { for (const k of ["accounts", "category", "except", "payee", "tag", "exceptTag", "by", "status", "type", "flow"]) p.delete(k); });
  const clearFiltersAndSearch = () => patchParams((p) => { for (const k of ["accounts", "category", "except", "payee", "tag", "exceptTag", "by", "status", "type", "flow", "uncat", "q", "metric"]) p.delete(k); });

  const [searchInput, setSearchInput] = useState(search);
  useEffect(() => setSearchInput(search), [search]);
  useEffect(() => {
    if (searchInput === search || (!searchInput.trim() && !search)) return;
    const timer = setTimeout(() => {
      const next = new URLSearchParams(searchParams);
      if (searchInput.trim()) next.set("q", searchInput);
      else next.delete("q");
      setSearchParams(next, { replace: true });
    }, 150);
    return () => clearTimeout(timer);
  }, [searchInput, search, searchParams, setSearchParams]);

  // "all" is everything the filters match, loaded or not.
  const [selectedIds, setSelectedIds] = useState<Set<string> | "all">(new Set());
  const loadedIds = useRef<string[]>([]);
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null);
  const [detailEdits, setDetailEdits] = useState<UnsavedRowEdits | null>(null);
  // A dialog that unmounts on close never runs its own focus restore.
  const detailOpener = useRef<HTMLElement | null>(null);
  const openTransactionDetails = useCallback((transaction: Transaction, unsaved?: UnsavedRowEdits) => {
    detailOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDetailEdits(unsaved ?? null);
    setSelectedTransaction(transaction);
  }, []);

  const registerUrl = searchParams.toString();
  useEffect(() => {
    setSelectedIds(new Set());
    setSelectedTransaction(null);
  }, [registerUrl]);

  // Run after the dialog has gone: while modal, the browser refuses focus behind it.
  useEffect(() => {
    if (selectedTransaction !== null) return;
    const opener = detailOpener.current;
    detailOpener.current = null;
    if (opener) focusOn(nearest(opener));
  }, [selectedTransaction]);

  const toggleSelected = useCallback((id: string) => setSelectedIds((prev) => {
    const next = new Set(prev === "all" ? loadedIds.current : prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const setManySelected = useCallback((ids: string[], selected: boolean) => setSelectedIds((prev) => {
    const next = new Set(prev === "all" ? loadedIds.current : prev);
    for (const id of ids) {
      if (selected) next.add(id);
      else next.delete(id);
    }
    return next;
  }), []);
  const clearSelection = () => setSelectedIds(new Set());

  const today = boot.data?.today;
  const currentPeriod = boot.data?.period;
  const range = useMemo(
    () => rangeToDates(rangeKey, customStart, customEnd, (today && parseIsoDate(today)) || new Date(2000, 0, 1), currentPeriod, previousMonthQ.data,
      rangeKey === "3m" ? previousMonthQ.data?.startDate : undefined),
    [rangeKey, customStart, customEnd, today, currentPeriod, previousMonthQ.data],
  );
  const completeCustom = rangeKey === "custom" && Boolean(customStart || customEnd);
  const needsPrevious = rangeKey === "last-month" || rangeKey === "3m";
  const rangeReady = completeCustom || rangeKey === "all" || (Boolean(today) && (!needsPrevious || Boolean(previousMonthQ.data)));
  const filters = useMemo(() => {
    const params = new URLSearchParams();
    for (const id of accountIds) params.append("accountId", id);
    for (const id of categoryIds) params.append("categoryId", id);
    for (const id of exceptCategoryIds) params.append("excludeCategoryId", id);
    for (const name of payeeNames) params.append("filterPayee", name);
    for (const tag of tags) params.append("tag", tag);
    for (const tag of exceptTags) params.append("excludeTag", tag);
    for (const id of createdBy) params.append("createdBy", id);
    for (const status of statuses) params.append("filterStatus", status);
    for (const type of types) params.append("filterType", type);
    if (moneyFlow !== "all") params.set("filterFlow", moneyFlow);
    if (uncategorizedOnly) params.set("uncategorised", "true");
    return params.toString();
  }, [accountIds, categoryIds, exceptCategoryIds, payeeNames, tags, exceptTags, createdBy, statuses, types, moneyFlow, uncategorizedOnly]);

  const accountsQ = useAccounts();
  const { txnQ, transactions: rows, totals } = useTransactionPages(range, filters, search, metric, rangeReady);
  const [payeeSearch, setPayeeSearch] = useState("");
  const [payeeQuery, setPayeeQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setPayeeQuery(payeeSearch), 250);
    return () => clearTimeout(t);
  }, [payeeSearch]);
  const payeesQ = usePayees(true, payeeQuery);
  const tagsQ = useTags();
  // A chosen tag stays listed so it can be cleared, even if no transaction has it any more.
  const tagChoices = useMemo(() => [
    ...[...tags, ...exceptTags].filter((name, i, all) => all.indexOf(name) === i && !tagsQ.data?.some((tag) => tag.name === name)).map((name) => ({ id: name, label: name })),
    ...(tagsQ.data ?? []).map(({ name, count }) => ({ id: name, label: name, detail: String(count) })),
  ], [tagsQ.data, tags, exceptTags]);
  const { members, personName } = useMembers();
  const people = [
    ...members.map(({ id, name, username }) => ({ id, label: name, detail: `@${username}` })),
    ...createdBy.filter((id) => !members.some((person) => person.id === id)).map((id) => ({ id, label: personName(id) })),
  ];
  const bulkCategorise = useBulkSetCategory();
  const bulkDone = useBulkDone();

  const accounts = useMemo(() => accountsQ.data ?? boot.data?.accounts ?? [], [accountsQ.data, boot.data?.accounts]);
  // An archived account still holds its history, so it stays in the list, after the others.
  const accountChoices = useMemo(() => [...accounts]
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.sortOrder - b.sortOrder)
    .map((a) => ({ id: a.id, label: a.name, detail: a.archived ? "Archived" : undefined })), [accounts]);
  const categoryGroups = useMemo(() => buildCategoryGroups(boot.data?.categories ?? [], boot.data?.categoryGroups ?? []), [boot.data?.categories, boot.data?.categoryGroups]);
  // Hidden ones too: past entries still have them.
  const names = useMemo(() => [...boot.data?.categories ?? [], ...boot.data?.hiddenCategories ?? []], [boot.data?.categories, boot.data?.hiddenCategories]);
  const filterGroups = useMemo(() => buildCategoryGroups(names, boot.data?.categoryGroups ?? [], { hidden: true }), [names, boot.data?.categoryGroups]);
  // Every save changes a balance, and a new accountName draws every row again, so it depends on the names alone.
  const accountNames = JSON.stringify(accounts.map((a) => [a.id, a.name]));
  const accountName = useMemo(() => {
    const map = new Map<string, string>(JSON.parse(accountNames));
    return (id: string) => map.get(id) ?? "";
  }, [accountNames]);
  const categoryName = useMemo(() => {
    // A card payment envelope is a budget line, not a spending category.
    const envelopeGroups = new Set((boot.data?.categoryGroups ?? []).filter((g) => isCardPaymentGroup(g.name)).map((g) => g.id));
    const map = new Map(names.map((c) => [c.id, envelopeGroups.has(c.groupId) ? `Card payment · ${c.name}` : c.name]));
    return (id: string | null) => (id ? (map.get(id) ?? "Uncategorised") : null);
  }, [names, boot.data?.categoryGroups]);

  const chipCategory = (id: string) => !boot.data ? "…" : names.some((c) => c.id === id) ? categoryName(id) : "deleted";

  // A row deleted or turned into a transfer elsewhere leaves the selection, or the server would refuse its whole batch on every retry.
  const selectable = useMemo(() => rows.filter((row) => !row.transferGroupId).map((row) => row.id), [rows]);
  useEffect(() => { loadedIds.current = selectable; }, [selectable]);
  const allSelected = selectedIds === "all";
  const selected = useMemo(() => (allSelected ? selectable : selectable.filter((id) => selectedIds.has(id))), [selectable, allSelected, selectedIds]);
  const selection: SelectionApi = useMemo(() => {
    const ids = new Set(selected);
    return { isSelected: (id) => ids.has(id), toggle: toggleSelected, setMany: setManySelected };
  }, [selected, toggleSelected, setManySelected]);
  const everyLoaded = selected.length > 0 && selected.length === selectable.length;
  const matchingSearch = selectableSearch(range, filters, search, metric);
  const matchingCount = useSearchCount(matchingSearch, rangeReady && (allSelected || (everyLoaded && txnQ.hasNextPage))).data;
  const selectedCount = allSelected ? matchingCount : selected.length;
  // A link from Overview or Bills can name one row to open.
  const requestedTransaction = searchParams.get("transaction");
  const detailQ = useTransaction(requestedTransaction);
  const openedRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!requestedTransaction) openedRequest.current = null;
    else if (detailQ.data && !detailQ.isFetching && !detailQ.isError && openedRequest.current !== requestedTransaction) {
      openedRequest.current = requestedTransaction;
      setDetailEdits(null);
      setSelectedTransaction(detailQ.data);
    }
  }, [detailQ.data, detailQ.isFetching, detailQ.isError, requestedTransaction]);

  // A chosen payee stays listed so it can be cleared, whatever the search returned.
  const payees = useMemo(
    () => [...new Set([...payeeNames, ...(payeesQ.data ?? []).map((payee) => payee.name)])]
      .sort((a, b) => a.localeCompare(b))
      .map((name) => ({ id: name, label: name })),
    [payeesQ.data, payeeNames],
  );
  const dayNets = totals?.groupNets;
  const blocks = useMemo(() => registerBlocks(groupByDate(rows, dayNets), totals?.monthNets, dayNets), [rows, dayNets, totals?.monthNets]);
  const scopedAccount = scoped ? accounts.find((a) => a.id === accountId) : undefined;
  const editedReport = searchParams.get("report");
  const reportFilters: ReportFilters = {
    ...(search.trim() && { query: search.trim() }),
    ...(accountIds.length > 0 && { accountId: accountIds }),
    ...(categoryIds.length > 0 && { categoryId: categoryIds }),
    ...(exceptCategoryIds.length > 0 && { excludeCategoryId: exceptCategoryIds }),
    ...(payeeNames.length > 0 && { filterPayee: payeeNames }),
    ...(tags.length > 0 && { tag: tags }),
    ...(exceptTags.length > 0 && { excludeTag: exceptTags }),
    ...(createdBy.length > 0 && { createdBy }),
    ...(uncategorizedOnly && { uncategorised: true as const }),
  };
  const unsaved = [
    ...statuses.map((status) => STATUS_LABELS[status]), ...types.map((type) => TYPE_LABELS[type]),
    ...(moneyFlow === "in" || moneyFlow === "out" ? [MONEY_FLOW_LABELS[moneyFlow]] : []),
    ...(metric && metric !== "spending" ? [METRIC_LABELS[metric]] : []),
  ];
  const rangeScope = useMemo(() => activeRangeScope(rangeKey, range), [rangeKey, range]);
  const hasActiveFilters = accountIds.length > 0 || categoryIds.length > 0 || exceptCategoryIds.length > 0 || payeeNames.length > 0 || tags.length > 0 || exceptTags.length > 0 || createdBy.length > 0 ||
    statuses.length > 0 || types.length > 0 || moneyFlow !== "all" || uncategorizedOnly || metric !== undefined;

  const filteredOut = Boolean(searchInput.trim()) || hasActiveFilters;
  // This month is also where a new ledger starts, so it needs an older transaction to say that others exist.
  const emptyDates = !filteredOut && !rangeScope.unbounded && (rangeKey !== "month" || Boolean(boot.data?.recentTransactions.length));
  const { startDate: firstDay, endDate: lastDay } = rangeEnds(range);

  const applyBulkCategory = (nextCategoryId: string | null) => {
    const ids = selected;
    const name = categoryName(nextCategoryId) ?? "Uncategorised";
    bulkCategorise.mutate({ ids, categoryId: nextCategoryId }, {
      onSuccess: ({ failed, changeIds }) => {
        if (failed.length) {
          setSelectedIds(current => new Set(failed.filter(id => current === "all" || current.has(id))));
          toast.add({ title: `Categorised ${ids.length - failed.length} of ${ids.length} transactions. Retry the remaining selection.`, type: "error" });
          return;
        }
        clearSelection();
        bulkDone(`Set ${ids.length} ${ids.length === 1 ? "transaction" : "transactions"} to ${name}`, changeIds);
      },
      onError: (err) => toast.add({ title: err instanceof Error ? err.message : "Could not set the category. Try again.", type: "error" }),
    });
  };

  const registerProps = {
    blocks, categoryGroups, categoryName, accountName, showAccount: !scoped, entryCount: rows.length, selection,
    onTransactionDetails: openTransactionDetails,
  };

  return (
    <>
      <PageHeader title={scopedAccount?.name ?? "Activity"} actions={scoped ? (
        <Link to="/accounts" className={buttonVariants({ variant: "ghost", size: "sm" })}>
          <ArrowLeft data-icon="inline-start" aria-hidden="true" />
          All accounts
        </Link>
      ) : <Link to="/history" className={buttonVariants({ variant: "ghost", size: "sm" })}>History</Link>} />
      <div className="grid min-w-0 gap-4">
        <FilterControls layout={isMobile ? "mobile" : "bar"}
          rangeKey={rangeKey} customStart={customStart} customEnd={customEnd}
          accountIds={accountIds} categoryIds={categoryIds} exceptCategoryIds={exceptCategoryIds} payeeNames={payeeNames} tags={tags} exceptTags={exceptTags} createdBy={createdBy} statuses={statuses} types={types}
          moneyFlow={moneyFlow} uncategorizedOnly={uncategorizedOnly} search={searchInput}
          accounts={accountChoices}
          categoryGroups={filterGroups} payees={payees} tagChoices={tagChoices} people={people} uncategorizedCount={totals?.uncategorizedCount ?? 0}
          onRange={setRange} onCustom={(which, value) => patchParams((p) => (value ? p.set(which, value) : p.delete(which)))}
          onAccounts={setAccounts} onCategories={setCategoryIds} onExceptCategories={setExceptCategoryIds} onPayees={setPayeeNames} onPayeeSearch={setPayeeSearch} onTags={setTags} onExceptTags={setExceptTags} onCreatedBy={setCreatedBy}
          onStatuses={setStatuses} onTypes={setTypes} onMoneyFlow={setMoneyFlow} onToggleUncategorized={toggleUncategorized}
          onSearch={setSearchInput} onClearCriteria={clearCriteria} />
        {editedReport ? <EditReport id={editedReport} filters={{ ...reportFilters, ...rangeEnds(range) }} unsaved={unsaved} ready={rangeReady} /> : null}
        <ActiveFilters
          action={!editedReport && rangeReady && (hasActiveFilters || search.trim() || rangeKey !== "month")
            ? <SaveReport filters={reportFilters} period={rangeEnds(range)} unsaved={unsaved} /> : null}
          chips={[
            ...accountIds.map((id) => ({ key: `account-${id}`, label: `Account: ${accountName(id) || (boot.data ? "deleted" : "…")}`, remove: () => setAccounts(accountIds.filter((value) => value !== id)) })),
            ...categoryIds.map((id) => ({ key: `category-${id}`, label: `Category: ${chipCategory(id)}`, remove: () => setCategoryIds(categoryIds.filter((value) => value !== id)) })),
            ...exceptCategoryIds.map((id) => ({ key: `except-${id}`, label: `Except: ${chipCategory(id)}`, remove: () => setExceptCategoryIds(exceptCategoryIds.filter((value) => value !== id)) })),
            ...payeeNames.map((name) => ({ key: `payee-${name}`, label: `Payee: ${name}`, remove: () => setPayeeNames(payeeNames.filter((value) => value !== name)) })),
            ...tags.map((tag) => ({ key: `tag-${tag}`, label: `Tag: ${tag}`, remove: () => setTags(tags.filter((value) => value !== tag)) })),
            ...exceptTags.map((tag) => ({ key: `except-tag-${tag}`, label: `Except tag: ${tag}`, remove: () => setExceptTags(exceptTags.filter((value) => value !== tag)) })),
            ...createdBy.map((id) => ({ key: `by-${id}`, label: `Logged by: ${personName(id)}`, remove: () => setCreatedBy(createdBy.filter((value) => value !== id)) })),
            ...statuses.map((status) => ({ key: `status-${status}`, label: `Status: ${STATUS_LABELS[status]}`, remove: () => setStatuses(statuses.filter((value) => value !== status)) })),
            ...types.map((type) => ({ key: `type-${type}`, label: `Type: ${TYPE_LABELS[type]}`, remove: () => setTypes(types.filter((value) => value !== type)) })),
            ...(moneyFlow !== "all" ? [{ key: "flow", label: `Money flow: ${MONEY_FLOW_LABELS[moneyFlow]}`, remove: () => setMoneyFlow("all") }] : []),
            ...(uncategorizedOnly ? [{ key: "uncategorized", label: "Uncategorised", remove: toggleUncategorized }] : []),
          ]}
        />
        {metric ? (
          <Alert aria-label="Overview evidence">
            <AlertTitle>
              {METRIC_LABELS[metric]}{" · "}
              {txnQ.isLoadingError ? "Could not load this figure" : !totals ? "Loading…" : (
                <b className="tabular-nums">{totals.metricCents === null ? "Unavailable" : fmtCents(totals.metricCents)}</b>
              )}
            </AlertTitle>
            <AlertDescription>
              <p>{formatOpenRange(rangeEnds(range).startDate, rangeEnds(range).endDate)}</p>
              <Button variant="link" size="inline" onClick={() => patchParams((p) => p.delete("metric"))}>
                Show all transactions
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {scopedAccount ? <AccountBalance account={scopedAccount} /> : null}
        {!txnQ.isLoadingError && <RegisterStats showMovement={scoped} showEconomic={!metric} totals={totals} />}
        <p role="status" className="sr-only">{selected.length > 0 && selectedCount !== undefined
          ? `${selectedCount} ${selectedCount === 1 ? "transaction" : "transactions"} selected` : null}</p>
        {selected.length > 0 ? (
          <div role="region" data-slot="selection-bar" aria-label="Selected transactions" className="pointer-events-none sticky bottom-6 z-toolbar order-last flex justify-center px-2">
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border bg-popover px-3 py-2 shadow-lg">
              <span className="text-sm font-medium tabular-nums">{selectedCount ?? "…"} selected</span>
              {!allSelected && everyLoaded && txnQ.hasNextPage && matchingCount !== undefined && matchingCount > selected.length
                ? <Button type="button" variant="link" size="sm" onClick={() => setSelectedIds("all")}>Select all {matchingCount} matching</Button> : null}
              <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>Cancel</Button>
              {allSelected ? null : <CategoryPicker value={null} groups={categoryGroups} onChange={applyBulkCategory}
                label="Category" disabled={bulkCategorise.isPending}
                trigger={<Button type="button" size="sm" variant="outline" />} />}
              {allSelected && matchingCount === undefined ? null : (
                <TagSelected ids={selected} matching={allSelected ? { search: matchingSearch, count: matchingCount! } : null}
                  onDone={(failed) => setSelectedIds((current) => new Set(failed.filter((id) => current === "all" || current.has(id))))} />
              )}
              {allSelected ? null : <BulkActions ids={selected} accounts={accounts} onDone={clearSelection} />}
            </div>
          </div>
        ) : null}
        {searchInput.trim() ? (
          <div className="flex flex-wrap items-center gap-2 text-sm" role="status" aria-label="Search scope">
            <span className="font-medium tabular-nums">
              {searchInput.trim() !== search.trim() || (!totals && !txnQ.isError)
                ? "Searching…"
                : !totals ? "Search unavailable"
                  : `${totals.entryCount} ${totals.entryCount === 1 ? "match" : "matches"}`}
            </span>
            <span className="text-muted-foreground" aria-hidden="true">·</span>
            <span className="text-muted-foreground">{rangeScope.label}</span>
            <span className="tabular-nums text-muted-foreground">{rangeScope.detail}</span>
            {rangeScope.unbounded ? null : (
              <Button type="button" variant="outline" size="sm" onClick={() => setRange("all")}>Search all history</Button>
            )}
          </div>
        ) : null}
        {!metric && !searchInput.trim() && rangeReady && (rangeKey === "month" || (rangeKey === "custom" && !completeCustom)) && currentPeriod ? <p className="text-sm text-muted-foreground" data-slot="activity-month-range">
          {formatPeriodRange(range.startDate, range.endDate)}
        </p> : null}
        {detailQ.isError && requestedTransaction ? (
          <Alert variant="destructive">
            <AlertTitle>Could not open this transaction.</AlertTitle>
            <AlertDescription>
              {detailQ.error.message}
              <Button variant="outline" size="sm" disabled={detailQ.isFetching} onClick={() => void detailQ.refetch()}>Retry transaction</Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {txnQ.isFetchNextPageError ? (
          <Alert variant="destructive">
            <AlertTitle>Some transactions did not load.</AlertTitle>
            <AlertDescription><Button variant="outline" size="sm" disabled={txnQ.isFetchingNextPage}
              onClick={() => void txnQ.fetchNextPage()}>Retry</Button></AlertDescription>
          </Alert>
        ) : null}
        <div role="region" aria-label="Activity register" tabIndex={-1} className="min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {boot.isLoadingError ? (
            <ErrorState message={boot.error.message} onRetry={() => void boot.refetch()} />
          ) : previousMonthQ.isLoadingError ? (
            <ErrorState message={previousMonthQ.error.message} onRetry={() => void previousMonthQ.refetch()} />
          ) : !boot.data || !rangeReady || txnQ.isLoading ? (
            <RegisterSkeleton />
          ) : txnQ.isLoadingError ? (
            <ErrorState message={txnQ.error.message} onRetry={() => void txnQ.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={filteredOut || emptyDates ? SearchX : Receipt}
              title={searchInput.trim() ? `No matches for "${searchInput.trim()}"` : hasActiveFilters ? "No transactions match the filters."
                : !emptyDates ? "No transactions yet."
                  : firstDay && lastDay ? `No transactions between ${formatPeriodDate(firstDay)} and ${formatPeriodDate(lastDay)}.`
                    : firstDay ? `No transactions from ${formatPeriodDate(firstDay)} on.` : `No transactions up to ${formatPeriodDate(lastDay!)}.`}
              hint={filteredOut ? "Clear the filters and search to see all transactions." : undefined}
              action={filteredOut ? { label: "Clear filters", onClick: clearFiltersAndSearch } : emptyDates ? { label: "Show all dates", onClick: () => setRange("all") } : { label: "Log expense", onClick: openLogExpense }}
            />
          ) : registerColumns ? <RegisterTable {...registerProps} /> : <RegisterList {...registerProps} />}
          {txnQ.hasNextPage && !txnQ.isFetchNextPageError ? (
            <div className="flex flex-wrap items-center justify-center gap-3 py-4">
              <span className="text-sm text-muted-foreground" role="status">Showing {rows.length} of {totals?.entryCount ?? rows.length} entries</span>
              <LoadMore loading={txnQ.isFetchingNextPage} onClick={() => void txnQ.fetchNextPage()} />
            </div>
          ) : null}
        </div>
      </div>
      <TransactionDetailDialog
        transaction={selectedTransaction}
        unsaved={detailEdits}
        accounts={accounts}
        categories={names}
        open={selectedTransaction !== null}
        onOpenChange={(open) => {
          if (open) return;
          setSelectedTransaction(null);
          setDetailEdits(null);
          if (requestedTransaction) patchParams((params) => params.delete("transaction"), true);
        }}
        onDeleted={clearSelection}
      />
    </>
  );
}

function amountTone(cents: number): string | undefined {
  return cents > 0 ? "text-positive" : undefined;
}

/** Cleared + Pending = Working, all server figures through today. A card below zero is normal, so only cash turns red. */
function AccountBalance({ account }: { account: Account }) {
  const working = account.balanceCents;
  return (<div className="grid gap-2">
    <BalanceEquation size="stat" label={`${account.name} balance`}
      terms={[
        { label: "Cleared", cents: account.clearedBalanceCents },
        { label: "Pending", cents: account.unclearedBalanceCents, operator: "+" },
      ]}
      result={{ label: "Working balance", cents: working, tone: working < 0 && !balanceIsOwed(account.kind) ? "text-destructive" : undefined }} />
    <UpcomingBalance account={account} />
  </div>);
}

/** Each figure keeps its cell while it loads, so the register below never moves. */
function RegisterStats({ showEconomic, showMovement, totals }: {
  showEconomic: boolean;
  showMovement: boolean;
  totals: RegisterTotals | undefined;
}) {
  const uncategorizedCount = totals?.uncategorizedCount ?? 0;
  if (showMovement) {
    if (!totals) return <p role="status" className="h-5 text-sm text-muted-foreground">Loading totals…</p>;
    const entries = `${totals.entryCount} ${totals.entryCount === 1 ? "transaction" : "transactions"}, ${uncategorizedCount > 0 ? uncategorizedNote(uncategorizedCount) : "all categorised"}`;
    return (
      <section aria-label="Register totals" className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm text-muted-foreground">
        <span>Money in <span className={cn("whitespace-nowrap tabular-nums text-foreground", amountTone(totals.inflowCents))}>{fmtCents(totals.inflowCents)}</span></span>
        <span aria-hidden="true">·</span>
        <span>Money out <span className="whitespace-nowrap tabular-nums text-foreground">{fmtCents(Math.abs(totals.outflowCents))}</span></span>
        <span aria-hidden="true">·</span>
        <span>Net <span className={cn("whitespace-nowrap tabular-nums text-foreground", amountTone(totals.netCents))}>{fmtCents(totals.netCents)}</span></span>
        <span aria-hidden="true">·</span>
        <span>{entries}</span>
      </section>
    );
  }
  return (
    <section className="flex flex-wrap gap-y-1 surface px-1 py-2 shadow-xs @3xl/page:divide-x @3xl/page:px-0 @3xl/page:py-0 dark:shadow-none" aria-label="Register totals" aria-busy={!totals || undefined}>
      {showEconomic && <>
        <RegisterStat label="Income" value={totals ? fmtCents(totals.incomeCents) : null} tone={totals && amountTone(totals.incomeCents)} />
        <RegisterStat label={totals?.refundsCents ? "Net spending" : "Spending"} value={totals ? fmtCents(totals.spendingCents) : null} />
        <RegisterStat label="Refunds" value={totals ? fmtCents(totals.refundsCents) : null} />
        {totals?.investingCents ? <RegisterStat label="Invested" value={fmtCents(totals.investingCents)} /> : null}
        <RegisterStat label="Net" value={totals ? fmtCents(totals.incomeAfterSpendingCents) : null} tone={totals && amountTone(totals.incomeAfterSpendingCents)} />
      </>}
      <RegisterStat label="Transactions" value={totals ? String(totals.entryCount) : null}
        note={totals ? uncategorizedCount > 0 ? uncategorizedNote(uncategorizedCount) : "all categorised" : undefined} />
    </section>
  );
}

function ActiveFilters({ chips, action }: { chips: Array<{ key: string; label: string; remove: () => void }>; action: ReactNode }) {
  if (chips.length === 0 && !action) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" aria-label="Active filters">
      {chips.length > 0 ? <span className="text-muted-foreground">Showing</span> : null}
      {chips.map((chip) => (
        <Button key={chip.key} variant="secondary" size="xs" onClick={chip.remove}>
          {chip.label}
          <span aria-hidden>×</span>
          <span className="sr-only">Remove {chip.label} filter</span>
        </Button>
      ))}
      {action}
    </div>
  );
}

function RegisterStat({ label, value, note, tone }: { label: string; value: string | null; note?: string; tone?: string }) {
  return (
    <div className="flex basis-1/2 flex-col gap-1 px-3 py-1.5 @max-3xl/page:min-w-max @max-3xl/page:last:basis-full @max-3xl/page:last:flex-row @max-3xl/page:last:flex-wrap @max-3xl/page:last:items-baseline @max-3xl/page:last:gap-x-2 @3xl/page:flex-1 @3xl/page:gap-2 @3xl/page:px-5 @3xl/page:py-4">
      <span className="eyebrow">{label}</span>
      <span className="flex flex-wrap items-baseline gap-x-1.5">
        <span className={cn("figure whitespace-nowrap text-xl @3xl/page:text-2xl", tone)}>{value ?? <Skeleton className="inline-block h-[0.75em] w-20 align-baseline" />}</span>
        {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
      </span>
    </div>
  );
}

/** Reads the refresh state itself, so that a refresh draws one button again and not the register. */
function LoadMore({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  // Loading a page would cancel a refresh in progress and leave the older totals on screen.
  return <Button variant="outline" disabled={useRegisterBusy()} onClick={onClick}>{loading ? "Loading…" : "Load more"}</Button>;
}

function RegisterSkeleton() {
  return (
    <Panel title="Register">
      <div role="status" aria-label="Loading activity" aria-busy="true" className="flex flex-col gap-px">
        {Array.from({ length: 10 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
      </div>
    </Panel>
  );
}
