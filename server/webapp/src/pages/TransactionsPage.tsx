import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowLeft, Plus, Receipt, SearchX } from "lucide-react";

import { useAccounts } from "@/api/accounts";
import { useCategories, useCategoryGroups } from "@/api/categories";
import { useBootstrap, useHouseholdMonth } from "@/api/ledger";
import { usePayees } from "@/api/payees";
import { type RegisterTotals, useActivityMetric, useBulkSetCategory, useTransaction, useTransactionPages } from "@/api/transactions";
import { BalanceEquation } from "@/components/BalanceEquation";
import { CategoryPicker } from "@/components/CategoryPicker";
import { PageHeader } from "@/components/PageHeader";
import { Panel } from "@/components/Panel";
import { balanceIsOwed } from "@/components/shell/nav";
import { useShellActions } from "@/components/shell/shellActions";
import { EmptyState, ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { parseIsoDate, shiftMonth } from "@/lib/dates";
import { fmtCents, fmtCentsSigned } from "@/lib/money";
import type { Account, Transaction } from "@/lib/types";
import { cn } from "@/lib/utils";
import { METRIC_LABELS, parseActivityMetric } from "./overview/evidence";
import { formatPeriodDate, formatPeriodRange } from "./overview/periodDates";
import { FilterControls } from "./transactions/FilterControls";
import {
  activeRangeScope,
  buildCategoryGroups,
  groupByDate,
  isCardPaymentGroup,
  isRangeKey,
  MONEY_FLOW_LABELS,
  parseRegisterUrlFilters,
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
import { RegisterTable } from "./transactions/RegisterTable";
import { uncategorizedNote } from "./transactions/registerFormat";
import { TransactionDetailDialog, type UnsavedRowEdits } from "./transactions/TransactionDetailDialog";

const PAGE_ROWS = 200;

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
  const customStart = searchParams.get("start") ?? "";
  const customEnd = searchParams.get("end") ?? "";
  const { accountIds, categoryIds, payeeNames, statuses, types, searchInput } = useMemo(() => parseRegisterUrlFilters(searchParams), [searchParams]);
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
  const setPayeeNames = (names: string[]) => setRepeatedParam("payee", names);
  const setStatuses = (next: TransactionStatus[]) => setRepeatedParam("status", next);
  const setTypes = (next: TransactionType[]) => setRepeatedParam("type", next);
  const setSearchInput = (value: string) => patchParams((p) => (value.trim() ? p.set("q", value) : p.delete("q")), true);
  const clearCriteria = () => patchParams((p) => { for (const k of ["accounts", "category", "payee", "status", "type", "flow"]) p.delete(k); });
  const clearFiltersAndSearch = () => patchParams((p) => { for (const k of ["accounts", "category", "payee", "status", "type", "flow", "uncat", "q", "metric"]) p.delete(k); });

  const [search, setSearch] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput), 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedTransaction, setSelectedTransaction] = useState<Transaction | null>(null);
  const [detailEdits, setDetailEdits] = useState<UnsavedRowEdits | null>(null);
  // A dialog that unmounts on close never runs its own focus restore.
  const detailOpener = useRef<HTMLElement | null>(null);
  const registerRef = useRef<HTMLDivElement>(null);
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
    if (opener?.isConnected) opener.focus();
  }, [selectedTransaction]);

  const toggleSelected = useCallback((id: string) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const setManySelected = useCallback((ids: string[], selected: boolean) => setSelectedIds((prev) => {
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
  const clearSelection = () => setSelectedIds(new Set());

  const today = boot.data?.today;
  const currentPeriod = boot.data?.period;
  const range = useMemo(
    () => rangeToDates(rangeKey, customStart, customEnd, (today && parseIsoDate(today)) || new Date(2000, 0, 1), currentPeriod, previousMonthQ.data,
      rangeKey === "3m" ? previousMonthQ.data?.startDate : undefined),
    [rangeKey, customStart, customEnd, today, currentPeriod, previousMonthQ.data],
  );
  const rangeReady = Boolean(today) && ((rangeKey !== "last-month" && rangeKey !== "3m") || Boolean(previousMonthQ.data));
  const filters = useMemo(() => {
    const params = new URLSearchParams();
    for (const id of accountIds) params.append("accountId", id);
    for (const id of categoryIds) params.append("categoryId", id);
    for (const name of payeeNames) params.append("filterPayee", name);
    for (const status of statuses) params.append("filterStatus", status);
    for (const type of types) params.append("filterType", type);
    if (moneyFlow !== "all") params.set("filterFlow", moneyFlow);
    if (uncategorizedOnly) params.set("uncategorised", "true");
    return params.toString();
  }, [accountIds, categoryIds, payeeNames, statuses, types, moneyFlow, uncategorizedOnly]);

  const accountsQ = useAccounts();
  const categoriesQ = useCategories();
  const groupsQ = useCategoryGroups();
  const txnQ = useTransactionPages(range, filters, search, metric, rangeReady);
  const [payeeSearch, setPayeeSearch] = useState("");
  const [payeeQuery, setPayeeQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setPayeeQuery(payeeSearch), 250);
    return () => clearTimeout(t);
  }, [payeeSearch]);
  const payeesQ = usePayees(true, payeeQuery);
  const bulkCategorise = useBulkSetCategory();

  const accounts = useMemo(() => accountsQ.data ?? [], [accountsQ.data]);
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived).sort((a, b) => a.sortOrder - b.sortOrder), [accounts]);
  const categoryGroups = useMemo(() => buildCategoryGroups(categoriesQ.data ?? [], groupsQ.data ?? []), [categoriesQ.data, groupsQ.data]);
  const accountName = useMemo(() => {
    const map = new Map(accounts.map((a) => [a.id, a.name]));
    return (id: string) => map.get(id) ?? "";
  }, [accounts]);
  const categoryName = useMemo(() => {
    // A card payment envelope is a budget line, not a spending category.
    const envelopeGroups = new Set((groupsQ.data ?? []).filter((g) => isCardPaymentGroup(g.name)).map((g) => g.id));
    const map = new Map((categoriesQ.data ?? []).map((c) => [c.id, envelopeGroups.has(c.groupId) ? `Card payment · ${c.name}` : c.name]));
    return (id: string | null) => (id ? (map.get(id) ?? "Uncategorised") : null);
  }, [categoriesQ.data, groupsQ.data]);

  const rows = txnQ.transactions;
  // The window resets per query, keyed on the query the rows come from rather than the URL, which runs ahead of the debounced search.
  const rowsKey = JSON.stringify([range, filters, search, metric]);
  const [rowWindow, setRowWindow] = useState({ key: rowsKey, count: PAGE_ROWS });
  if (rowWindow.key !== rowsKey) setRowWindow({ key: rowsKey, count: PAGE_ROWS });
  const visibleCount = rowWindow.key === rowsKey ? rowWindow.count : PAGE_ROWS;
  const visibleRows = useMemo(() => rows.slice(0, visibleCount), [rows, visibleCount]);
  const showMore = () => {
    setRowWindow({ key: rowsKey, count: visibleCount + PAGE_ROWS });
    if (rows.length < visibleCount + PAGE_ROWS && txnQ.hasNextPage) void txnQ.fetchNextPage();
  };

  // A link from Overview or Bills can name one row to open.
  const requestedTransaction = searchParams.get("transaction");
  const detailQ = useTransaction(requestedTransaction);
  const openedRequest = useRef<string | null>(null);
  useEffect(() => {
    if (detailQ.data && requestedTransaction && openedRequest.current !== requestedTransaction) {
      openedRequest.current = requestedTransaction;
      setDetailEdits(null);
      setSelectedTransaction(detailQ.data);
    }
  }, [detailQ.data, requestedTransaction]);

  const showEconomicFigures = !scoped && !metric;
  const income = useActivityMetric(range, filters, search, "income", rangeReady && showEconomicFigures);
  const spending = useActivityMetric(range, filters, search, "spending", rangeReady && showEconomicFigures);
  const refunds = useActivityMetric(range, filters, search, "refunds", rangeReady && showEconomicFigures);
  const economic = income.data != null && spending.data != null && refunds.data != null
    ? { income: income.data, spending: spending.data, refunds: refunds.data, net: income.data - spending.data } : null;
  const economicFailed = income.isError || spending.isError || refunds.isError;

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
  const rangeScope = useMemo(() => activeRangeScope(rangeKey, range), [rangeKey, range]);
  const uncategorizedCount = txnQ.totals?.uncategorizedCount ?? 0;
  const hasActiveFilters = accountIds.length > 0 || categoryIds.length > 0 || payeeNames.length > 0 ||
    statuses.length > 0 || types.length > 0 || moneyFlow !== "all" || uncategorizedOnly || metric !== undefined;

  const applyBulkCategory = (nextCategoryId: string | null) => {
    const ids = [...selectedIds];
    const name = categoryName(nextCategoryId) ?? "Uncategorised";
    bulkCategorise.mutate({ ids, categoryId: nextCategoryId }, {
      onSuccess: () => {
        clearSelection();
        toast.add({ title: `Set ${ids.length} ${ids.length === 1 ? "transaction" : "transactions"} to ${name}`, type: "success" });
      },
      onError: (err) => toast.add({ title: err instanceof Error ? err.message : "Could not set the category. Try again.", type: "error" }),
    });
  };

  const registerProps = {
    blocks, categoryGroups, categoryName, accountName, showAccount: !scoped, entryCount: visibleRows.length, selection,
    onTransactionDetails: openTransactionDetails,
  };

  return (
    <>
      <PageHeader title={scopedAccount?.name ?? "Activity"} actions={<>
        {scoped ? (
          <Link to="/accounts" className={buttonVariants({ variant: "ghost", size: "sm" })}>
            <ArrowLeft data-icon="inline-start" aria-hidden="true" />
            All accounts
          </Link>
        ) : null}
        <Button size="sm" variant="secondary" onClick={openLogExpense}>
          <Plus data-icon="inline-start" aria-hidden="true" />
          Log transaction
        </Button>
      </>} />
      <div className="grid min-w-0 gap-4">
        <FilterControls layout={isMobile ? "mobile" : "bar"}
          rangeKey={rangeKey} customStart={customStart} customEnd={customEnd}
          accountIds={accountIds} categoryIds={categoryIds} payeeNames={payeeNames} statuses={statuses} types={types}
          moneyFlow={moneyFlow} uncategorizedOnly={uncategorizedOnly} search={searchInput}
          accounts={activeAccounts.map((account) => ({ id: account.id, label: account.name }))}
          categoryGroups={categoryGroups} payees={payees} showAccount uncategorizedCount={uncategorizedCount}
          onRange={setRange} onCustom={(which, value) => patchParams((p) => (value ? p.set(which, value) : p.delete(which)))}
          onAccounts={setAccounts} onCategories={setCategoryIds} onPayees={setPayeeNames} onPayeeSearch={setPayeeSearch}
          onStatuses={setStatuses} onTypes={setTypes} onMoneyFlow={setMoneyFlow} onToggleUncategorized={toggleUncategorized}
          onSearch={setSearchInput} onClearCriteria={clearCriteria} />
        <ActiveFilters
          chips={[
            ...accountIds.map((id) => ({ key: `account-${id}`, label: `Account: ${accountName(id) || id}`, remove: () => setAccounts(accountIds.filter((value) => value !== id)) })),
            ...categoryIds.map((id) => ({ key: `category-${id}`, label: `Category: ${categoryName(id) ?? id}`, remove: () => setCategoryIds(categoryIds.filter((value) => value !== id)) })),
            ...payeeNames.map((name) => ({ key: `payee-${name}`, label: `Payee: ${name}`, remove: () => setPayeeNames(payeeNames.filter((value) => value !== name)) })),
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
              {txnQ.isError ? "Could not load this figure" : !txnQ.totals ? "Loading…" : (
                <b className="tabular-nums">{txnQ.totals.metricCents === null ? "Unavailable" : fmtCents(txnQ.totals.metricCents)}</b>
              )}
            </AlertTitle>
            <AlertDescription>
              <p>Transactions in this figure, {range.startDate} to {range.endDate}.</p>
              <Button variant="link" size="sm" className="h-auto p-0" onClick={() => patchParams((p) => p.delete("metric"))}>
                Show all transactions
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {scopedAccount ? <AccountBalance account={scopedAccount} /> : null}
        {txnQ.isError ? null : <RegisterStats economic={economic} economicPending={showEconomicFigures && !economic && !economicFailed}
          showMovement={scoped} totals={txnQ.totals} uncategorizedCount={uncategorizedCount} />}
        {showEconomicFigures && economicFailed ? (
          <Alert variant="destructive">
            <AlertTitle>Financial figures are unavailable.</AlertTitle>
            <AlertDescription><Button variant="outline" size="sm"
              onClick={() => { void income.refetch(); void spending.refetch(); void refunds.refetch(); }}>Retry</Button></AlertDescription>
          </Alert>
        ) : null}
        {selectedIds.size > 0 ? (
          <div role="region" aria-label="Selected transactions" className="pointer-events-none sticky bottom-6 z-30 order-last flex justify-center px-2">
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border bg-popover px-3 py-2 shadow-lg">
              <span className="text-sm font-medium tabular-nums">{selectedIds.size} selected</span>
              <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>Cancel</Button>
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
              <Button type="button" variant="outline" size="sm" onClick={() => setRange("all")}>Search all history</Button>
            )}
          </div>
        ) : null}
        {rangeReady && rangeKey === "month" && currentPeriod ? <p className="text-sm text-muted-foreground" data-slot="activity-month-range">
          {formatPeriodRange(currentPeriod.startDate, currentPeriod.endDate)} · Through {formatPeriodDate(boot.data?.today ?? range.endDate)}
        </p> : null}
        {txnQ.isFetchNextPageError ? (
          <Alert variant="destructive">
            <AlertTitle>Some transactions did not load.</AlertTitle>
            <AlertDescription><Button variant="outline" size="sm" disabled={txnQ.isFetchingNextPage}
              onClick={() => void txnQ.fetchNextPage()}>Retry</Button></AlertDescription>
          </Alert>
        ) : null}
        <div ref={registerRef} role="region" aria-label="Activity register" tabIndex={-1} className="min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {boot.isError ? (
            <ErrorState message={boot.error.message} onRetry={() => void boot.refetch()} />
          ) : previousMonthQ.isError ? (
            <ErrorState message={previousMonthQ.error.message} onRetry={() => void previousMonthQ.refetch()} />
          ) : !rangeReady || txnQ.isLoading ? (
            <RegisterSkeleton />
          ) : txnQ.isError && !txnQ.isFetchNextPageError ? (
            <ErrorState message={txnQ.error.message} onRetry={() => void txnQ.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState
              icon={searchInput.trim() || hasActiveFilters ? SearchX : Receipt}
              title={searchInput.trim() ? `No matches for "${searchInput.trim()}"` : hasActiveFilters ? "No transactions match the filters." : "No transactions yet."}
              hint={searchInput.trim() || hasActiveFilters ? "Clear the filters and search to see all transactions." : "Press N or use Log expense to add the first one."}
              action={searchInput.trim() || hasActiveFilters ? { label: "Clear filters", onClick: clearFiltersAndSearch } : undefined}
            />
          ) : registerColumns ? <RegisterTable {...registerProps} /> : <RegisterList {...registerProps} />}
          {(visibleRows.length < rows.length || txnQ.hasNextPage) && !txnQ.isFetchNextPageError ? (
            <div className="flex flex-wrap items-center justify-center gap-3 py-4">
              <span className="text-sm text-muted-foreground" role="status">Showing {visibleRows.length} of {txnQ.totals?.entryCount ?? rows.length} entries</span>
              <Button variant="outline" disabled={txnQ.isFetchingNextPage} onClick={showMore}>
                {txnQ.isFetchingNextPage ? "Loading…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      <TransactionDetailDialog
        transaction={selectedTransaction}
        unsaved={detailEdits}
        accounts={accounts}
        categories={categoriesQ.data ?? []}
        open={selectedTransaction !== null}
        onOpenChange={(open) => {
          if (open) return;
          setSelectedTransaction(null);
          setDetailEdits(null);
          if (requestedTransaction) patchParams((params) => params.delete("transaction"), true);
        }}
        onDeleted={() => {
          clearSelection();
          detailOpener.current = registerRef.current;
        }}
      />
    </>
  );
}

function amountTone(cents: number): string | undefined {
  return cents > 0 ? "text-positive" : undefined;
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
      result={{ label: "Working balance", cents: working, tone: working < 0 && !balanceIsOwed(account.kind) ? "text-destructive" : undefined }} />
  );
}

/** Each figure keeps its cell while it loads, so the register below never moves. */
function RegisterStats({ economic, economicPending, showMovement, totals, uncategorizedCount }: {
  economic: { income: number; spending: number; refunds: number; net: number } | null;
  economicPending: boolean;
  showMovement: boolean;
  totals: RegisterTotals | undefined;
  uncategorizedCount: number;
}) {
  if (showMovement) {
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
    <section className="grid grid-cols-2 gap-y-1 rounded-[1.25rem] border bg-card px-1 py-2 shadow-xs @3xl/page:flex @3xl/page:divide-x @3xl/page:px-0 @3xl/page:py-0 dark:shadow-none" aria-label="Register totals" aria-busy={economicPending || !totals || undefined}>
      {economic ? <>
        <RegisterStat label="Income" value={fmtCents(economic.income)} tone={amountTone(economic.income)} />
        <RegisterStat label="Spending" value={fmtCents(economic.spending)} />
        <RegisterStat label="Refunds" value={fmtCents(economic.refunds)} />
        <RegisterStat label="Net" value={fmtCentsSigned(economic.net)} tone={amountTone(economic.net)} />
      </> : economicPending ? ["Income", "Spending", "Refunds", "Net"].map((label) => <RegisterStat key={label} label={label} value={null} />) : null}
      <RegisterStat label="Transactions" value={totals ? String(totals.entryCount) : null}
        note={totals ? uncategorizedCount > 0 ? uncategorizedNote(uncategorizedCount) : "all categorised" : undefined} />
    </section>
  );
}

function ActiveFilters({ chips }: { chips: Array<{ key: string; label: string; remove: () => void }> }) {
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

function RegisterStat({ label, value, note, tone }: { label: string; value: string | null; note?: string; tone?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 px-4 py-2 @3xl/page:flex-1 @3xl/page:px-5 @3xl/page:py-4">
      <span className="eyebrow">{label}</span>
      <span className="flex flex-wrap items-baseline gap-x-1.5">
        <span className={cn("figure text-xl @3xl/page:text-2xl", tone)}>{value ?? <Skeleton className="inline-block h-[0.75em] w-20 align-baseline" />}</span>
        {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
      </span>
    </div>
  );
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
