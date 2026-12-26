import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Calculator, ChevronDown, ChevronLeft, ChevronRight, CreditCard, FolderOpen, FolderPlus, ListFilter, MoveRight, Pencil, Plus, RotateCcw, Search, X } from "lucide-react";
import { useLocation, useSearchParams } from "react-router";

import { type BudgetCategoryPlan, type BudgetGroupPlan, type BudgetPlan, useAssignBudget, useBudgetPlan } from "@/api/budget";
import { useBootstrap } from "@/api/ledger";
import { isReviewLink, parseReview } from "@/api/planning";
import { BalanceEquation } from "@/components/BalanceEquation";
import { CategoryMark } from "@/components/CategoryMark";
import { ColumnAmount, Figure, MoneyColumns } from "@/components/Figure";
import { EmptyState, ErrorState } from "@/components/states";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { toast } from "@/components/ui/toast";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { formatPeriodRange } from "./overview/periodDates";
import { isMonthKey, monthTitle, shiftMonth as shiftMonthKey } from "@/lib/dates";
import { currencyMinorDigits, fmtCents, fmtCentsSigned, fmtExact, moneyColumn, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import { cn } from "cn";
import { useUndo } from "@/undo/UndoProvider";
import { AutoAssignMenu } from "./budget/AutoAssignMenu";
import { type CategoryEdit, CategoryEditor } from "./budget/CategoryEditor";
import { PlanReview, type Review } from "./budget/PlanReview";
import { countFilters, filterGroups, type PlanFilter } from "./budget/planUtils";
import { AvailablePill, STATUS_LABEL, categoryNote, isOverspent } from "./budget/planStatus";
import { SpendBar } from "./budget/SpendBar";
import { TargetCard } from "./budget/TargetCard";

const PLAN_STACKED_QUERY = "(width < 82rem)";
const PLAN_TREE_INDENT = "ps-9";
const FILTER_ON = "h-9 rounded-lg border-transparent bg-transparent px-3 text-muted-foreground shadow-none @max-md/page:px-2 @max-md/page:text-xs dark:border-transparent aria-pressed:border-border aria-pressed:bg-card aria-pressed:text-primary aria-pressed:shadow-xs";
const INSPECTOR_LAYOUT = "flex flex-col gap-4 min-[82rem]:col-start-2 min-[82rem]:row-start-1 min-[82rem]:row-span-3 min-[82rem]:sticky min-[82rem]:top-6 min-[82rem]:[align-self:start] min-[82rem]:max-h-[calc(100dvh-3rem)] min-[82rem]:overflow-y-auto min-[82rem]:transform-gpu";

/** A card's synthesised payment category is the server's, not a user envelope, so it does not start a plan. */
function isPlanUnstarted(categories: readonly { isCreditCardPayment: boolean }[]): boolean {
  return categories.every((category) => category.isCreditCardPayment);
}

function categoryTriggerId(categoryId: string): string {
  return `plan-category-${categoryId}`;
}

export function BudgetPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const launch = useBootstrap();
  const { hash } = useLocation();
  const [localReview, setReview] = useState<Review | null>(null);
  const move = (category: BudgetCategoryPlan) => setReview({ kind: "move", category });
  const [edit, setEdit] = useState<CategoryEdit | null>(null);
  const rawMonth = searchParams.get("month");
  const month = isMonthKey(rawMonth) ? rawMonth : (launch.data?.month ?? "");
  const anchor = useMemo(() => {
    const [year, monthNumber] = month.split("-").map(Number);
    return new Date(year || 2000, (monthNumber || 1) - 1, 1);
  }, [month]);
  const rawFilter = searchParams.get("filter");
  const statusFilter: PlanFilter | null = rawFilter === "overspent" || rawFilter === "underfunded" ? rawFilter : null;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const filtered = statusFilter !== null || term !== "";
  const stacked = useMediaQuery(PLAN_STACKED_QUERY);
  const returnFocusTo = useRef<string | null>(null);
  const current = launch.data?.month === month;
  const other = useBudgetPlan(launch.data && !current ? month : null);
  const plan = current ? launch.data?.budget : other.data;

  const allGroups = useMemo(() => plan?.groups ?? [], [plan]);
  const allCategories = useMemo(() => allGroups.flatMap((group) => group.categories), [allGroups]);
  // Not `allCategories.length === 0`: a card-only workspace has a synthesised payment reservation.
  const unstarted = useMemo(() => isPlanUnstarted(allCategories), [allCategories]);
  const statusCounts = useMemo(() => countFilters(allCategories), [allCategories]);
  const selected = allCategories.find((category) => category.categoryId === selectedId) ?? null;
  const visibleGroups = useMemo(() => filterGroups(allGroups, statusFilter, term), [allGroups, statusFilter, term]);
  const visibleCategories = useMemo(() => visibleGroups.flatMap((group) => group.categories), [visibleGroups]);

  const selectCategory = (categoryId: string) => {
    returnFocusTo.current = categoryId;
    setSelectedId(categoryId);
  };
  const closeCategoryInspector = () => setSelectedId(null);
  // Run after the sheet has gone: while modal, the browser refuses focus behind it.
  useEffect(() => {
    if (selectedId !== null) return;
    const previous = returnFocusTo.current;
    returnFocusTo.current = null;
    if (previous) document.getElementById(categoryTriggerId(previous))?.focus();
  }, [selectedId]);

  const requestedCover = searchParams.get("cover");
  useEffect(() => {
    if (!requestedCover || !plan) return;
    const category = allCategories.find(c => c.categoryId === requestedCover);
    if (category && category.availableCents < 0) setReview({ kind: "move", category });
    const next = new URLSearchParams(searchParams);
    next.delete("cover");
    setSearchParams(next, { replace: true });
  }, [requestedCover, plan, allCategories, searchParams, setSearchParams]);

  const requestedCategory = searchParams.get("category");
  useEffect(() => {
    if (!requestedCategory || !allCategories.some((category) => category.categoryId === requestedCategory)) return;
    setSelectedId(requestedCategory);
    const next = new URLSearchParams(searchParams);
    next.delete("category");
    setSearchParams(next, { replace: true });
  }, [requestedCategory, allCategories, searchParams, setSearchParams]);

  const shiftMonth = (delta: number) => {
    const next = new URLSearchParams(searchParams);
    next.delete("filter");
    next.set("month", shiftMonthKey(month, delta));
    setSearchParams(next);
  };
  const clearFilters = () => {
    setSearch("");
    const next = new URLSearchParams(searchParams);
    next.delete("filter");
    setSearchParams(next, { replace: true });
  };
  const toggleFilter = (filter: PlanFilter) => {
    const next = new URLSearchParams(searchParams);
    next.delete("filter");
    if (statusFilter !== filter) next.set("filter", filter);
    setSearchParams(next, { replace: true });
  };

  const failed = launch.isLoadingError ? launch : other.isLoadingError ? other : null;
  if (failed) return <><PageHeader title="Plan" /><ErrorState message={failed.error?.message} onRetry={() => void failed.refetch()} /></>;
  if (!month || !plan) return <><PageHeader title="Plan">{month && <MonthArrows anchor={anchor} onShiftMonth={shiftMonth} />}</PageHeader><BudgetSkeleton /></>;
  const userGroups = (launch.data?.categoryGroups ?? []).filter(group => !isCardPaymentGroupId(allGroups, group.id));
  const groups = userGroups.filter(group => !group.isIncome);
  const offPlan = userGroups.filter(group => !allGroups.some(row => row.groupId === group.id));
  const firstGroup = groups[0];
  const preview = searchParams.get("preview");
  const review: Review | null = isReviewLink(hash) ? { kind: "proposal", input: parseReview(hash) }
    : preview === "purchase" || preview === "payday" ? { kind: preview } : localReview;
  const closeReview = () => {
    setReview(null);
    if (preview || isReviewLink(hash)) {
      const next = new URLSearchParams(searchParams);
      next.delete("preview");
      setSearchParams(next, { replace: true });
    }
  };
  const dialog = review && <PlanReview key={month + hash + review.kind} plan={plan} review={review} onClose={closeReview} />;
  const editableGroup = (groupId: string) => groups.find((group) => group.id === groupId);

  return (
    <>
      <div className="flex flex-col gap-3">
        <PlanToolbar
          anchor={anchor}
          addMenu={
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
                <Plus className="@max-[22rem]/page:hidden" data-icon="inline-start" aria-hidden="true" /> Add
                <ChevronDown data-icon="inline-end" aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {firstGroup && <DropdownMenuItem onClick={() => setEdit({ kind: "category", groupId: firstGroup.id, category: null })}>
                  <Plus /> Add category
                </DropdownMenuItem>}
                <DropdownMenuItem onClick={() => setEdit({ kind: "group", group: null })}>
                  <FolderPlus /> Add group
                </DropdownMenuItem>
                {offPlan.map(group => <DropdownMenuItem key={group.id} onClick={() => setEdit({ kind: "group", group })}>
                  <Pencil /> Edit group {group.name}
                </DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
          }
          plan={plan}
          search={search}
          onSearch={setSearch}
          statusCounts={statusCounts}
          statusFilter={statusFilter}
          onShiftMonth={shiftMonth}
          onToggleFilter={toggleFilter}
          onClearFilters={clearFilters}
          onReview={setReview}
          unstarted={unstarted}
        />
        <div
          className={cn("grid gap-5", (!unstarted || selected !== null) && "min-[82rem]:grid-cols-[minmax(0,1fr)_18.5rem]")}
        >
          <section className="min-w-0 min-[82rem]:col-start-1" aria-label={`${monthTitle(anchor)} plan`}>
            <PlanGrid key={month} filtered={filtered} onClearFilters={clearFilters} groups={visibleGroups} allCategories={allCategories} onMove={move} month={month} selectedId={selectedId} onSelect={selectCategory}
              onEditGroup={(groupId) => { const group = editableGroup(groupId); if (group) setEdit({ kind: "group", group }); }}
              onAddCategory={(groupId) => setEdit({ kind: "category", groupId, category: null })} />
          </section>
          {selected && !stacked
            ? <CategoryInspector key={`${month}-${selected.categoryId}`} category={selected} month={month} readyToAssign={plan.readyToAssign} onMove={move} onClose={closeCategoryInspector}
                onEdit={() => setEdit({ kind: "category", groupId: groupOf(allGroups, selected.categoryId), category: { id: selected.categoryId, name: selected.categoryName } })} />
            : !unstarted
              ? <PlanInspector
                  anchor={anchor}
                  categoryCount={allCategories.length}
                  visibleCount={visibleCategories.length}
                  filtered={filtered}
                  plan={plan}
                />
              : null}
        </div>
      </div>
      {stacked && selected ? (
        <Sheet open onOpenChange={(next) => { if (!next) closeCategoryInspector(); }}>
          <SheetContent
            side="right"
            className="w-[26rem] max-w-[calc(100%-2rem)]"
            aria-labelledby="plan-category-sheet-title"
          >
            <SheetHeader>
              <SheetTitle id="plan-category-sheet-title">{selected.categoryName}</SheetTitle>
            </SheetHeader>
            <div className="flex-1 overflow-y-auto px-6">
              <CategoryInspector key={`${month}-${selected.categoryId}`} variant="sheet" category={selected} month={month} readyToAssign={plan.readyToAssign} onMove={move}
                onEdit={() => setEdit({ kind: "category", groupId: groupOf(allGroups, selected.categoryId), category: { id: selected.categoryId, name: selected.categoryName } })} />
            </div>
            <SheetFooter>
              <Button variant="outline" className="w-full" onClick={closeCategoryInspector}>Back to plan</Button>
            </SheetFooter>
            {dialog}
          </SheetContent>
        </Sheet>
      ) : dialog}
      {edit ? <CategoryEditor edit={edit} groups={groups} onClose={() => {
        if (edit.kind === "category" && edit.category) setSelectedId(null);
        setEdit(null);
      }} /> : null}
    </>
  );
}

function groupOf(groups: BudgetGroupPlan[], categoryId: string): string {
  return groups.find((group) => group.categories.some((category) => category.categoryId === categoryId))?.groupId ?? "";
}

/** The card payment group is the server's; its envelopes follow the card accounts. */
function isCardPaymentGroupId(groups: BudgetGroupPlan[], groupId: string): boolean {
  return groups.some((group) => group.groupId === groupId && group.categories.length > 0 && group.categories.every((category) => category.isCreditCardPayment));
}

function readyToAssignWords(readyToAssign: number, unstarted: boolean): { label: string; hint: string } {
  if (readyToAssign > 0) return { label: "Ready to Assign", hint: "Assign this money to categories." };
  if (readyToAssign < 0) return { label: "Assigned more than you have", hint: "Take money back from a category." };
  return unstarted
    ? { label: "No plan yet", hint: "Add money to a budget account to start." }
    : { label: "All money assigned", hint: "All money is in categories." };
}

function MonthArrows({ anchor, onShiftMonth, children }: { anchor: Date; onShiftMonth: (delta: number) => void; children?: ReactNode }) {
  return (
    <div className="flex items-center gap-1 @max-md/page:ms-auto">
      <Button variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => onShiftMonth(-1)}>
        <ChevronLeft aria-hidden="true" />
      </Button>
      <div className="min-w-0 text-center">
        <h2 className="text-base font-bold leading-tight">{monthTitle(anchor)}</h2>
        {children}
      </div>
      <Button variant="ghost" size="icon-sm" aria-label="Next month" onClick={() => onShiftMonth(1)}>
        <ChevronRight aria-hidden="true" />
      </Button>
    </div>
  );
}

function PlanToolbar({ anchor, addMenu, plan, search, onSearch, statusCounts, statusFilter, onShiftMonth, onToggleFilter, onClearFilters, onReview, unstarted }: {
  anchor: Date;
  addMenu: ReactNode;
  plan: BudgetPlan;
  search: string;
  onSearch: (value: string) => void;
  statusCounts: Record<PlanFilter, number>;
  statusFilter: PlanFilter | null;
  onShiftMonth: (delta: number) => void;
  onToggleFilter: (filter: PlanFilter) => void;
  onClearFilters: () => void;
  onReview: (review: Review) => void;
  unstarted: boolean;
}) {
  const { month, readyToAssign, readyToAssignParts: parts, period } = plan;
  const words = readyToAssignWords(readyToAssign, unstarted);
  const chips: { filter: PlanFilter; label: string }[] = [
    { filter: "overspent", label: `${statusCounts.overspent} overspent` },
    { filter: "underfunded", label: `${statusCounts.underfunded} ${statusCounts.underfunded === 1 ? "needs" : "need"} money` },
  ];
  return (
    <section className="flex flex-col gap-3 @md/page:gap-5" aria-label="Plan controls">
      <PageHeader title="Plan" actions={<>
        {!unstarted && <>
          <Button variant="outline" size="sm" onClick={() => onReview({ kind: "purchase" })}><Calculator className="@max-[22rem]/page:hidden" aria-hidden="true" /> What if?</Button>
          <AutoAssignMenu month={month} />
        </>}
        {addMenu}
      </>}>
        <MonthArrows anchor={anchor} onShiftMonth={onShiftMonth}>
          {!period.startDate.endsWith("-01") && <p className="text-xs text-muted-foreground" data-slot="plan-month-range">{formatPeriodRange(period.startDate, period.endDate)}</p>}
        </MonthArrows>
      </PageHeader>
      <div data-slot="ready-to-assign" data-state={readyToAssign > 0 ? "pos" : readyToAssign < 0 ? "neg" : "zero"}
        className={cn("flex flex-wrap items-center gap-x-2 gap-y-2 rounded-2xl p-4 @max-md/page:grid @max-md/page:grid-cols-[1fr_auto] @max-md/page:gap-y-0 @md/page:gap-x-8 @2xl/page:p-6",
          readyToAssign < 0 ? "bg-money-out-soft text-foreground" : "valley bg-panel text-panel-foreground")}>
        <div className="flex min-w-0 flex-col gap-1">
          <span className={cn("eyebrow", readyToAssign >= 0 && "text-panel-muted")}>{words.label}</span>
          <strong className="text-[clamp(1.5rem,1rem+5cqi,2.75rem)]"><Figure cents={readyToAssign} /></strong>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-sm @max-md/page:contents flex-col has-[details[open]]:basis-full has-[details[open]]:items-start">
          {!unstarted && readyToAssign > 0
            ? <Button variant="secondary" size="sm" className="bg-panel-foreground text-panel hover:bg-panel-muted @max-md/page:px-2" onClick={() => onReview({ kind: "payday" })}>Plan payday <ArrowRight className="@max-md/page:hidden" aria-hidden="true" /></Button>
            : <span className={cn("font-medium", !unstarted && readyToAssign >= 0 && "@max-md/page:hidden")}>{words.hint}</span>}
          {!unstarted && <details className="col-span-full max-w-full text-sm open:w-full open:rounded-lg open:bg-background open:p-3 open:text-foreground">
            <summary className="focus-ring cursor-pointer rounded-sm hover:underline active:opacity-75 @max-md/page:min-h-11 @max-md/page:leading-[44px]">How it adds up</summary>
            <BalanceEquation size="inline" label="How Ready to Assign adds up"
              terms={[
                { label: "Bank and cash", cents: parts.cashCents },
                { label: "Available", cents: parts.availableCents, operator: "−" },
                ...(parts.creditOverspentCents !== 0
                  ? [{ label: "Card overspending", cents: parts.creditOverspentCents, operator: "−" as const }] : []),
                ...(parts.laterAssignedCents !== 0
                  ? [{ label: "Assigned to later months", cents: parts.laterAssignedCents, operator: "−" as const }] : []),
              ]}
              result={{ label: "Ready to Assign", cents: readyToAssign }} />
          </details>}
        </div>
      </div>
      {!unstarted ? (
        <div className="plan-filters flex flex-wrap items-center gap-1" role="group" aria-label="Plan filters">
          <label className="relative order-last ms-auto flex min-w-0 items-center">
            <Search className="pointer-events-none absolute start-3 size-4 text-muted-foreground" aria-hidden="true" />
            <Input className="w-9 border-border bg-card ps-9 @max-xl/page:pe-0 @max-xl/page:placeholder:text-transparent @xl/page:w-60" type="search" placeholder="Find a category or group" aria-label="Find a category or group"
              value={search} onChange={(event) => onSearch(event.target.value)} />
          </label>
          <Button variant="outline" size="sm" className={FILTER_ON} aria-pressed={statusFilter === null} onClick={onClearFilters}>
            All
          </Button>
          {chips.map((chip) => (
            <Button
              key={chip.filter}
              variant="outline"
              size="sm"
              className={FILTER_ON}
              aria-pressed={statusFilter === chip.filter}
              disabled={statusCounts[chip.filter] === 0 && statusFilter !== chip.filter}
              onClick={() => onToggleFilter(chip.filter)}
            >
              {chip.label}
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}

interface GroupActions {
  onMove: (category: BudgetCategoryPlan) => void;
  onEditGroup: (groupId: string) => void;
  onAddCategory: (groupId: string) => void;
}

function PlanGrid({ onMove, filtered, onClearFilters, groups, allCategories, month, selectedId, onSelect, onEditGroup, onAddCategory }: GroupActions & { filtered: boolean; onClearFilters: () => void; groups: BudgetGroupPlan[]; allCategories: BudgetCategoryPlan[]; month: string; selectedId: string | null; onSelect: (id: string) => void }) {
  // Ask whether anything exists, not `unstarted`: a card-only plan still has a row to filter.
  if (groups.length === 0) {
    return allCategories.length === 0
      ? <EmptyState icon={FolderOpen} title="No categories yet." hint="Choose Add to create a group and its first category." />
      : <EmptyState icon={ListFilter} title="No categories match this filter." action={{ label: "Clear filters", onClick: onClearFilters }} />;
  }
  const rows = groups.flatMap(group => [...group.categories, group.totals]);
  return (
    <MoneyColumns value={{
      assigned: moneyColumn(rows.map(row => row.assignedCents)),
      activity: moneyColumn(rows.map(row => row.activityCents)),
      available: moneyColumn(rows.map(row => row.availableCents)),
    }}>
    <div className="@container/plan w-full overflow-clip rounded-2xl border bg-card shadow-xs">
      <Table className="plan-table table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="leading-10 @[34rem]/plan:min-w-56">Category</TableHead>
            <TableHead className="w-28 text-right @max-[34rem]/plan:hidden">Assigned</TableHead>
            <TableHead className="w-28 text-right @max-[40rem]/plan:hidden">Activity</TableHead>
            <TableHead className="w-32 text-right leading-10">Available</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((group) => (
            <GroupRows key={`${group.groupId}-${filtered}`} filtered={filtered} group={group} onMove={onMove} month={month} selectedId={selectedId} onSelect={onSelect}
              onEditGroup={onEditGroup} onAddCategory={onAddCategory} />
          ))}
        </TableBody>
      </Table>
    </div>
    </MoneyColumns>
  );
}

function GroupRows({ filtered, group, onMove, month, selectedId, onSelect, onEditGroup, onAddCategory }: GroupActions & { filtered: boolean; group: BudgetGroupPlan; month: string; selectedId: string | null; onSelect: (id: string) => void }) {
  const [collapsed, setCollapsed] = useState(false);
  const serverOwned = group.categories.length > 0 && group.categories.every((category) => category.isCreditCardPayment);
  const { assignedCents, activityCents, availableCents } = group.totals;
  return (
    <Fragment>
      <TableRow data-slot="plan-group" className="group/plan-group bg-muted font-bold hover:bg-accent">
        <TableCell className="py-2.5 pointer-coarse:py-1">
          <span className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn("relative h-auto min-h-7 min-w-0 flex-1 basis-20 justify-start rounded-none border-0 px-0 py-0 text-left font-semibold hover:bg-transparent aria-expanded:bg-transparent", PLAN_TREE_INDENT)}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              <ChevronRight
                className={cn("absolute left-0 transition-transform", !collapsed && "rotate-90")}
                aria-hidden="true"
              />
              <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                <span data-slot="plan-group-name" className="wrap-anywhere whitespace-normal">{group.groupName}</span>{" "}
                <small className="text-xs font-normal whitespace-normal text-muted-foreground @max-[28rem]/plan:sr-only">
                  {group.categories.some((category) => category.isCreditCardPayment) ? "Not spending · " : ""}
                  {group.categories.length} {group.categories.length === 1 ? "category" : "categories"}
                </small>
              </span>
            </Button>
            {serverOwned ? null : <>
              <Button type="button" variant="ghost" size="icon-xs" aria-label={`Add a category to ${group.groupName}`} title="Add category"
                className="shrink-0 text-muted-foreground opacity-60 group-hover/plan-group:opacity-100 focus-visible:opacity-100 @max-[20rem]/plan:hidden"
                onClick={() => onAddCategory(group.groupId)}>
                <Plus aria-hidden="true" />
              </Button>
              <Button type="button" variant="ghost" size="icon-xs" aria-label={`Edit group ${group.groupName}`} title="Edit group"
                className="shrink-0 text-muted-foreground opacity-60 group-hover/plan-group:opacity-100 focus-visible:opacity-100"
                onClick={() => onEditGroup(group.groupId)}>
                <Pencil aria-hidden="true" />
              </Button>
            </>}
          </span>
        </TableCell>
        {filtered ? <TableCell colSpan={3} /> : <>
          <TableCell className="py-2.5 text-right tabular-nums @max-[34rem]/plan:hidden"><span data-slot="plan-amount"><ColumnAmount column="assigned" cents={assignedCents} /></span></TableCell>
          <ActivityCell cents={activityCents} />
          <TableCell className={cn("py-2.5 text-right tabular-nums", availableCents < 0 && "text-money-out")}>
            <span data-slot="plan-amount"><ColumnAmount column="available" cents={availableCents} /></span>
          </TableCell>
        </>}
      </TableRow>
      {!collapsed && group.categories.map((category) => (
        <CategoryRow key={category.categoryId} category={category} onMove={onMove} month={month} selected={category.categoryId === selectedId} onSelect={onSelect} />
      ))}
    </Fragment>
  );
}

function CategoryRow({ category, onMove, month, selected, onSelect }: { category: BudgetCategoryPlan; onMove: GroupActions["onMove"]; month: string; selected: boolean; onSelect: (id: string) => void }) {
  const note = categoryNote(category);
  return (
    <TableRow
      data-slot="plan-category"
      data-selected={selected || undefined}
      data-status={category.status}
      aria-current={selected ? "true" : undefined}
      className={cn("cursor-pointer hover:bg-accent/50", selected && "bg-accent/60")}
      onClick={() => onSelect(category.categoryId)}
    >
      <TableCell className={cn("relative py-2 whitespace-normal pointer-coarse:py-1", selected && "before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary")}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          id={categoryTriggerId(category.categoryId)}
          className={cn("relative h-auto min-h-7 w-full flex-col items-start gap-0 rounded-none border-0 px-0 py-0 text-start font-normal whitespace-normal hover:bg-transparent", PLAN_TREE_INDENT)}
          aria-pressed={selected}
          onClick={(event) => { event.stopPropagation(); onSelect(category.categoryId); }}
        >
          <span className="flex max-w-full min-w-0 items-center gap-2.5">
            <CategoryMark name={category.categoryName} icon={category.isCreditCardPayment ? CreditCard : undefined} className="absolute start-0 size-7 rounded-lg bg-primary/8 p-1.5 text-primary" />
            <span data-slot="plan-category-name" className="max-w-full wrap-anywhere text-sm font-semibold">
              {category.categoryName}
            </span>
          </span>
          {note ? (
            <small data-slot="plan-category-note" className={cn("text-xs whitespace-normal",
              category.status === "overspent" ? "text-money-out" : category.status === "overspent_card" || category.status === "underfunded" ? "text-warning" : "text-muted-foreground")}>
              {note}
            </small>
          ) : category.upcomingCents > 0 ? (
            <small className="flex items-center gap-1 text-xs text-muted-foreground">
              <RotateCcw className="size-3" aria-hidden="true" /> {fmtCents(category.upcomingCents)} in bills ahead
            </small>
          ) : null}
        </Button>
        <div className="ps-9 text-xs text-muted-foreground tabular-nums @max-[34rem]/plan:hidden @[40rem]/plan:hidden">
          Activity {fmtCentsSigned(category.activityCents)}
        </div>
      </TableCell>
      <TableCell className="py-2 text-end tabular-nums @max-[34rem]/plan:col-start-1 @max-[34rem]/plan:row-start-2 @max-[34rem]/plan:pbs-0 @max-[34rem]/plan:ps-4">
        <div className="flex flex-wrap items-center justify-end gap-1 @max-[34rem]/plan:justify-start">
          <span className="text-xs text-muted-foreground @[34rem]/plan:hidden">Assigned</span>
          <AssignedCell category={category} month={month} />
        </div>
      </TableCell>
      <ActivityCell cents={category.activityCents} category={category} />
      <TableCell className="py-2 text-right @max-[34rem]/plan:col-start-2 @max-[34rem]/plan:row-span-2 @max-[34rem]/plan:row-start-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-auto max-w-full rounded-lg border-0 p-0 hover:bg-transparent"
          onClick={(event) => { event.stopPropagation(); onMove(category); }}
          aria-label={`Move money for ${category.categoryName}: ${STATUS_LABEL[category.status]}, ${fmtExact(category.availableCents)} available`}
        >
          <AvailablePill category={category} />
        </Button>
      </TableCell>
    </TableRow>
  );
}

function ActivityCell({ cents, category }: { cents: number; category?: BudgetCategoryPlan }) {
  return (
    <TableCell className={cn("relative text-end tabular-nums @max-[40rem]/plan:hidden", cents > 0 && "text-money-in", cents === 0 && "text-muted-foreground")}>
      <span data-slot="plan-amount"><ColumnAmount column="activity" cents={cents} /></span>
      {category && <SpendBar category={category} />}
    </TableCell>
  );
}

function PlanInspector({ anchor, categoryCount, visibleCount, filtered, plan }: {
  anchor: Date; categoryCount: number; visibleCount: number; filtered: boolean; plan: BudgetPlan;
}) {
  const { assignedCents, activityCents, availableCents } = plan.totals;
  const format = moneyColumn([assignedCents, activityCents, availableCents, plan.targetsNeededCents, plan.underfundedCents]);
  const row = "flex items-baseline justify-between gap-3 border-b py-2.5";
  return (
    <aside className={INSPECTOR_LAYOUT} data-slot="plan-inspector" aria-label={`${monthTitle(anchor)} plan summary`}>
      <section className="flex flex-col gap-1 rounded-2xl border bg-card p-4 shadow-xs dark:shadow-none">
        <h2 className="sheet-title">Plan summary</h2>
        {filtered ? <p className="pt-1 text-sm text-muted-foreground">{`Showing ${visibleCount} of ${categoryCount} categories. Totals cover all of them.`}</p> : null}
        <dl className="flex flex-col text-sm">
          <div className={row}><dt className="text-muted-foreground">Assigned</dt><dd className="tabular-nums">{format(assignedCents)}</dd></div>
          <div className={row}><dt className="text-muted-foreground">Activity</dt><dd className={cn("tabular-nums", activityCents > 0 && "text-money-in")}>{format(activityCents)}</dd></div>
          <div className={cn(row, "font-semibold")}><dt>Available</dt><dd className={cn("tabular-nums", availableCents < 0 && "text-money-out")}>{format(availableCents)}</dd></div>
        </dl>
        <h3 className="eyebrow pbs-4" id="plan-targets-heading">Targets</h3>
        {plan.targetsNeededCents > 0 && <progress className="funding-progress my-2" aria-label="Monthly targets funded"
          max={plan.targetsNeededCents} value={Math.max(0, plan.targetsNeededCents - plan.underfundedCents)} />}
        <dl className="flex flex-col text-sm" aria-labelledby="plan-targets-heading">
          <div className={row}><dt className="text-muted-foreground">Cost of this month</dt><dd className="tabular-nums">{format(plan.targetsNeededCents)}</dd></div>
          <div className={cn(row, "font-semibold", plan.underfundedCents > 0 && "text-warning")}><dt>Still needed</dt><dd className="tabular-nums">{format(plan.underfundedCents)}</dd></div>
        </dl>
        {plan.targetsNeededCents === 0 ? <p className="pt-2 text-sm text-muted-foreground">Select a category and create a target to see what each month costs.</p> : null}
        <Collapsible data-slot="inspector-defs" className="pt-2 text-sm">
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ms-[0.9375rem] text-muted-foreground" />}>
            Budget terms
            <ChevronDown data-icon="inline-end" className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsibleContent render={<dl className="mt-2 flex flex-col gap-2 text-muted-foreground" />}>
            <div><dt className="font-medium text-foreground">Ready to Assign</dt><dd>Money in bank and cash accounts that has no category yet.</dd></div>
            <div><dt className="font-medium text-foreground">Assigned</dt><dd>Money given to each category this month.</dd></div>
            <div><dt className="font-medium text-foreground">Activity</dt><dd>Changes from purchases, refunds and card payments, including money reserved for the card bill.</dd></div>
            <div><dt className="font-medium text-foreground">Available</dt><dd>What each category holds now, including money carried over from earlier months.</dd></div>
            <div><dt className="font-medium text-foreground">Overspent</dt><dd>Cash overspending resets next month and comes out of Ready to Assign. Overspending on a card resets too, but stays as card debt.</dd></div>
            <div><dt className="font-medium text-foreground">Cost of this month</dt><dd>What all targets ask for this month.</dd></div>
            <div><dt className="font-medium text-foreground">Still needed</dt><dd>What the targets ask for beyond this month's assignments.</dd></div>
          </CollapsibleContent>
        </Collapsible>
      </section>
    </aside>
  );
}

function CategoryInspector({ category, month, readyToAssign, onMove, variant = "panel", onClose, onEdit }: { category: BudgetCategoryPlan; month: string; readyToAssign: number; onMove: GroupActions["onMove"]; variant?: "panel" | "sheet"; onClose?: () => void; onEdit: () => void }) {
  const carried = category.availableCents - category.assignedCents - category.activityCents;
  const format = moneyColumn([carried, category.assignedCents, category.activityCents, category.availableCents, category.upcomingCents]);
  const note = categoryNote(category);
  return (
    <aside className={variant === "panel" ? INSPECTOR_LAYOUT : "flex flex-col gap-4"} data-slot={variant === "panel" ? "plan-inspector" : undefined} aria-label={`${category.categoryName} details`}>
      <section className={cn("flex flex-col gap-3", variant === "panel" && "rounded-2xl border bg-card p-4 shadow-xs dark:shadow-none")}>
        {variant === "sheet" ? null : (
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <p className="eyebrow">Category details</p>
              <h2 className="sheet-title">{category.categoryName}</h2>
            </div>
            <div className="flex items-center">
              {category.isCreditCardPayment ? null : (
                <Button variant="ghost" size="icon-sm" aria-label={`Rename or delete ${category.categoryName}`} onClick={onEdit}>
                  <Pencil aria-hidden="true" />
                </Button>
              )}
              <Button variant="ghost" size="icon-sm" aria-label="Show month summary" onClick={onClose}>
                <X aria-hidden="true" />
              </Button>
            </div>
          </div>
        )}
        <div className="flex items-center justify-between gap-3">
          <p data-slot="category-status" className={cn("text-sm font-medium",
            isOverspent(category.status) ? "text-money-out" : category.status === "underfunded" ? "text-warning" : "text-muted-foreground")}>
            {category.isCreditCardPayment ? "Card payment · not spending" : note ?? STATUS_LABEL[category.status]}
          </p>
          <AvailablePill category={category} />
        </div>
        <dl className="flex flex-col gap-1.5 text-sm">
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Carried over</dt><dd className="tabular-nums">{format(carried)}</dd></div>
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Assigned this month</dt><dd className="tabular-nums">{format(category.assignedCents)}</dd></div>
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Activity this month</dt><dd className={cn("tabular-nums", category.activityCents > 0 && "text-money-in")}>{format(category.activityCents)}</dd></div>
          <div className="flex items-baseline justify-between gap-3 font-medium"><dt>Available</dt><dd className={cn("tabular-nums", category.availableCents < 0 && "text-money-out")}>{format(category.availableCents)}</dd></div>
          {category.upcomingCents > 0 ? (
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">Bills still ahead</dt>
              <dd className="tabular-nums">{format(category.upcomingCents)}</dd>
            </div>
          ) : null}
        </dl>
        <Button type="button" variant="outline" className="self-start" onClick={() => onMove(category)}>
          <MoveRight data-icon="inline-start" aria-hidden="true" /> {isOverspent(category.status) ? "Cover overspending" : "Move money"}
        </Button>
      </section>
      {category.isCreditCardPayment ? null : <TargetCard category={category} month={month} readyToAssign={readyToAssign} />}
      {variant === "sheet" && !category.isCreditCardPayment ? (
        <Button type="button" variant="ghost" className="self-start" onClick={onEdit}>
          <Pencil data-icon="inline-start" aria-hidden="true" /> Rename or delete
        </Button>
      ) : null}
    </aside>
  );
}

function AssignedCell({ category, month }: { category: BudgetCategoryPlan; month: string }) {
  const assign = useAssignBudget();
  const { trackAssign } = useUndo();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const committedRef = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const focusCategory = () => document.getElementById(categoryTriggerId(category.categoryId))?.focus();

  function finish(direction: number) {
    setEditing(false);
    const current = input.current;
    if (!direction || !current || document.activeElement !== current) return;
    const cells = Array.from(current.closest("table")?.querySelectorAll<HTMLElement>("[data-assignment]") ?? []);
    const next = cells[cells.indexOf(current) + direction];
    if (next instanceof HTMLButtonElement) next.click();
    else if (next) next.focus();
    else focusCategory();
  }

  function commit(direction = 0) {
    if (committedRef.current) return;
    const reading = readMajorUnits(draft, { allowNegative: true, allowZero: true });
    if (!reading.ok) {
      toast.add({ title: majorUnitErrorText(reading.error, currencyMinorDigits()), type: "error" });
      return;
    }
    committedRef.current = true;
    const previousAssignedCents = category.assignedCents;
    const assignedCents = reading.minor;
    if (assignedCents === previousAssignedCents) return finish(direction);
    assign.mutate({ categoryId: category.categoryId, month, assignedCents }, {
      onSuccess: () => {
        trackAssign({ categoryId: category.categoryId, month, previousAssignedCents,
          label: `Assigned ${fmtCents(assignedCents)} to ${category.categoryName}` });
        finish(direction);
      },
      onError: (error) => {
        committedRef.current = false;
        toast.add({ title: error.message || "Could not update the plan. Try again.", type: "error" });
      },
    });
  }

  if (editing) {
    return (
      <Input
        ref={input}
        data-assignment
        autoFocus
        readOnly={assign.isPending}
        aria-busy={assign.isPending}
        className="h-7 w-28 max-w-full text-end tabular-nums"
        type="text"
        inputMode="decimal"
        aria-label={`Assigned to ${category.categoryName}`}
        value={draft}
        onClick={(event) => event.stopPropagation()}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => commit()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || committedRef.current) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commit(event.shiftKey ? -1 : 1);
          }
          if (event.key === "Escape") {
            event.preventDefault();
            committedRef.current = true;
            setEditing(false);
            focusCategory();
          }
        }}
      />
    );
  }
  return (
    <Button
      data-assignment
      type="button"
      variant="ghost"
      size="sm"
      className={cn("rounded-sm border-0 px-0 font-medium tabular-nums @max-[34rem]/plan:h-6 @max-[34rem]/plan:text-xs @max-[34rem]/plan:text-primary @max-[34rem]/plan:underline @max-[34rem]/plan:underline-offset-2", category.assignedCents === 0 && "text-muted-foreground")}
      aria-label={`Edit assigned amount for ${category.categoryName}: ${fmtExact(category.assignedCents)}`}
      onClick={(event) => { event.stopPropagation(); committedRef.current = false; setDraft(formatMajorUnits(category.assignedCents)); setEditing(true); }}
    >
      <span data-slot="plan-amount"><ColumnAmount column="assigned" cents={category.assignedCents} /></span>
    </Button>
  );
}

function BudgetSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-44 w-full" />
      <Skeleton className="h-120 w-full" />
    </div>
  );
}
