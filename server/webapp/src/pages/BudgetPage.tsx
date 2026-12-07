import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, CreditCard, FolderOpen, FolderPlus, ListFilter, MoveRight, Pencil, Plus, RotateCcw, X } from "lucide-react";
import { useSearchParams } from "react-router";

import { type BudgetCategoryPlan, type BudgetGroupPlan, type BudgetPlan, type CategoryStatus, useAssignBudget, useBudgetPlan } from "@/api/budget";
import { useCategoryGroups, useToday } from "@/api/ledger";
import { BalanceEquation } from "@/components/BalanceEquation";
import { CategoryMark } from "@/components/CategoryMark";
import { Figure } from "@/components/Figure";
import { EmptyState, ErrorState } from "@/components/states";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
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
import { currencyMinorDigits, fmtCents, fmtCentsSigned, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import { cn } from "@/lib/utils";
import { useUndo } from "@/undo/UndoProvider";
import { AutoAssignMenu } from "./budget/AutoAssignMenu";
import { type CategoryEdit, CategoryEditor } from "./budget/CategoryEditor";
import { MoveMoneyForm, MoveMoneyPopover } from "./budget/MoveMoneyPopover";
import { orderPlanGroups } from "./budget/planUtils";
import { AvailablePill, STATUS_LABEL, categoryNote, isOverspent } from "./budget/planStatus";
import { SpendBar } from "./budget/SpendBar";
import { TargetCard } from "./budget/TargetCard";

const PLAN_STACKED_QUERY = "(width < 82rem)";
const PLAN_TREE_INDENT = "pl-6";
const FILTER_ON = "aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background aria-pressed:hover:bg-foreground/90";
// Decoration that tells groups apart; a band never states a status.
const GROUP_BANDS = ["bg-band-1 hover:bg-band-1 has-aria-expanded:bg-band-1", "bg-band-2 hover:bg-band-2 has-aria-expanded:bg-band-2", "bg-band-3 hover:bg-band-3 has-aria-expanded:bg-band-3", "bg-band-4 hover:bg-band-4 has-aria-expanded:bg-band-4"];
const INSPECTOR_LAYOUT = "flex flex-col gap-4 min-[82rem]:col-start-2 min-[82rem]:row-start-1 min-[82rem]:row-span-3 min-[82rem]:sticky min-[82rem]:top-6 min-[82rem]:[align-self:start] min-[82rem]:max-h-[calc(100dvh-6.5rem)] min-[82rem]:overflow-y-auto min-[82rem]:transform-gpu";

/** A card's synthesised payment category is the server's, not a user envelope, so it does not start a plan. */
function isPlanUnstarted(categories: readonly { isCreditCardPayment: boolean }[]): boolean {
  return categories.every((category) => category.isCreditCardPayment);
}

function categoryTriggerId(categoryId: string): string {
  return `plan-category-${categoryId}`;
}

export function BudgetPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const today = useToday();
  const groupsQ = useCategoryGroups();
  const [edit, setEdit] = useState<CategoryEdit | null>(null);
  const rawMonth = searchParams.get("month");
  const month = isMonthKey(rawMonth) ? rawMonth : (today.month ?? "");
  const anchor = useMemo(() => {
    const [year, monthNumber] = month.split("-").map(Number);
    return new Date(year || 2000, (monthNumber || 1) - 1, 1);
  }, [month]);
  const rawFilter = searchParams.get("filter");
  const statusFilter: PlanFilter | null = rawFilter === "overspent" || rawFilter === "underfunded" ? rawFilter : null;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const planRef = useRef<HTMLDivElement>(null);
  const stacked = useMediaQuery(PLAN_STACKED_QUERY);
  const returnFocusTo = useRef<string | null>(null);
  const planQ = useBudgetPlan(month || null);

  const allGroups = useMemo(() => orderPlanGroups(planQ.data?.groups ?? []), [planQ.data]);
  const allCategories = useMemo(() => allGroups.flatMap((group) => group.categories), [allGroups]);
  // Not `allCategories.length === 0`: a card-only workspace has a synthesised payment reservation.
  const unstarted = useMemo(() => isPlanUnstarted(allCategories), [allCategories]);
  const statusCounts = useMemo(() => countFilters(allCategories), [allCategories]);
  const selected = allCategories.find((category) => category.categoryId === selectedId) ?? null;
  const visibleGroups = useMemo(() => {
    if (statusFilter === null) return allGroups;
    return allGroups
      .map((group) => ({ ...group, categories: group.categories.filter((category) => matchesFilter(category.status, statusFilter)) }))
      .filter((group) => group.categories.length > 0);
  }, [allGroups, statusFilter]);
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

  if (groupsQ.isError && !isMonthKey(rawMonth)) return <><PageHeader title="Plan" /><ErrorState message={groupsQ.error.message} onRetry={() => void groupsQ.refetch()} /></>;
  if (!month) return <><PageHeader title="Plan" /><BudgetSkeleton /></>;
  if (planQ.isError) return <><PageHeader title="Plan" /><ErrorState message={planQ.error?.message} onRetry={() => void planQ.refetch()} /></>;
  if (planQ.isLoading || !planQ.data) return <><PageHeader title="Plan" /><BudgetSkeleton /></>;
  const groups = groupsQ.data ?? [];
  const editableGroup = (groupId: string) => groups.find((group) => group.id === groupId);

  return (
    <>
      <PageHeader title="Plan" actions={
        <Button variant="outline" size="sm" onClick={() => setEdit({ kind: "group", group: null })}>
          <FolderPlus data-icon="inline-start" aria-hidden="true" />
          Add group
        </Button>
      } />
      <div className="flex flex-col gap-8">
        <PlanToolbar
          anchor={anchor}
          month={month}
          readyToAssign={planQ.data.readyToAssign}
          parts={planQ.data.readyToAssignParts}
          statusCounts={statusCounts}
          statusFilter={statusFilter}
          onShiftMonth={shiftMonth}
          onToggleFilter={toggleFilter}
          onClearFilters={clearFilters}
          unstarted={unstarted}
          range={formatPeriodRange(planQ.data.period.startDate, planQ.data.period.endDate)}
        />
        <div
          className={cn("grid gap-6", (!unstarted || selected !== null) && "min-[82rem]:grid-cols-[minmax(0,1fr)_22rem]")}
          ref={planRef}
        >
          <section className="min-w-0 min-[82rem]:col-start-1" aria-label={`${monthTitle(anchor)} plan`}>
            <PlanGrid groups={visibleGroups} allCategories={allCategories} month={month} selectedId={selectedId} onSelect={selectCategory}
              onEditGroup={(groupId) => { const group = editableGroup(groupId); if (group) setEdit({ kind: "group", group }); }}
              onAddCategory={(groupId) => setEdit({ kind: "category", groupId, category: null })} />
          </section>
          {selected && !stacked
            ? <CategoryInspector category={selected} month={month} readyToAssign={planQ.data.readyToAssign} allCategories={allCategories} onClose={closeCategoryInspector}
                onEdit={() => setEdit({ kind: "category", groupId: groupOf(allGroups, selected.categoryId), category: { id: selected.categoryId, name: selected.categoryName } })} />
            : !unstarted
              ? <PlanInspector
                  anchor={anchor}
                  categoryCount={allCategories.length}
                  visibleCount={visibleCategories.length}
                  filtered={statusFilter !== null}
                  plan={planQ.data}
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
              <CategoryInspector variant="sheet" category={selected} month={month} readyToAssign={planQ.data.readyToAssign} allCategories={allCategories}
                onEdit={() => setEdit({ kind: "category", groupId: groupOf(allGroups, selected.categoryId), category: { id: selected.categoryId, name: selected.categoryName } })} />
            </div>
            <SheetFooter>
              <Button variant="outline" className="w-full" onClick={closeCategoryInspector}>Back to plan</Button>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      ) : null}
      {edit ? <CategoryEditor edit={edit} groups={groups.filter((group) => !isCardPaymentGroupId(allGroups, group.id))} onClose={() => {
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

type PlanFilter = Extract<CategoryStatus, "overspent" | "underfunded">;

function matchesFilter(status: CategoryStatus, filter: PlanFilter): boolean {
  return filter === "overspent" ? isOverspent(status) : status === filter;
}

function countFilters(categories: BudgetCategoryPlan[]): Record<PlanFilter, number> {
  return {
    overspent: categories.filter((category) => matchesFilter(category.status, "overspent")).length,
    underfunded: categories.filter((category) => matchesFilter(category.status, "underfunded")).length,
  };
}

function readyToAssignWords(readyToAssign: number, unstarted: boolean): { label: string; hint: string } {
  if (readyToAssign > 0) return { label: "Ready to Assign", hint: "Assign this money to categories." };
  if (readyToAssign < 0) return { label: "Assigned more than you have", hint: "Take money back from a category." };
  return unstarted
    ? { label: "No plan yet", hint: "Add money to a budget account to start." }
    : { label: "All money assigned", hint: "All money is in categories." };
}

function PlanToolbar({ anchor, month, readyToAssign, parts, statusCounts, statusFilter, onShiftMonth, onToggleFilter, onClearFilters, unstarted, range }: {
  anchor: Date;
  month: string;
  readyToAssign: number;
  parts: BudgetPlan["readyToAssignParts"];
  statusCounts: Record<PlanFilter, number>;
  statusFilter: PlanFilter | null;
  onShiftMonth: (delta: number) => void;
  onToggleFilter: (filter: PlanFilter) => void;
  onClearFilters: () => void;
  unstarted: boolean;
  range: string;
}) {
  const words = readyToAssignWords(readyToAssign, unstarted);
  const chips: { filter: PlanFilter; label: string }[] = [
    { filter: "overspent", label: `${statusCounts.overspent} overspent` },
    { filter: "underfunded", label: `${statusCounts.underfunded} ${statusCounts.underfunded === 1 ? "needs" : "need"} money` },
  ];
  return (
    <section className="flex flex-col gap-5" aria-label="Plan controls">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => onShiftMonth(-1)}>
            <ChevronLeft aria-hidden="true" />
          </Button>
          <div className="flex flex-col">
            <h2 className="font-heading text-xl font-bold leading-tight tracking-[-0.02em]">{monthTitle(anchor)}</h2>
            <p className="text-xs text-muted-foreground" data-slot="plan-month-range">{range}</p>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label="Next month" onClick={() => onShiftMonth(1)}>
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
        {!unstarted ? <AutoAssignMenu month={month} /> : null}
      </div>
      <div className="grid gap-4 @3xl/page:has-[>section]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div
        data-slot="ready-to-assign"
        data-state={readyToAssign > 0 ? "pos" : readyToAssign < 0 ? "neg" : "zero"}
        className={cn("relative isolate flex flex-col gap-3 overflow-hidden rounded-[1.75rem] p-6 sm:p-8",
          "after:pointer-events-none after:absolute after:-top-16 after:-right-16 after:-z-10 after:size-64 after:rounded-full after:border-[2.75rem] after:border-current after:opacity-[0.06]",
          readyToAssign < 0 ? "bg-money-out-soft text-foreground" : "bg-panel text-panel-foreground")}
      >
        <span className={cn("eyebrow", readyToAssign >= 0 && "text-panel-muted")}>{words.label}</span>
        <strong className="text-[2.75rem] @3xl/page:text-6xl">
          <Figure cents={readyToAssign} />
        </strong>
        <span className="text-[0.9375rem] font-medium">{words.hint}</span>
        {!unstarted ? <BalanceEquation size="inline" label="How Ready to Assign adds up"
          terms={[
            { label: "Bank and cash", cents: parts.cashCents },
            { label: "Available", cents: parts.availableCents, operator: "−" },
            ...(parts.creditOverspentCents !== 0
              ? [{ label: "Card overspending", cents: parts.creditOverspentCents, operator: "−" as const }] : []),
            ...(parts.laterAssignedCents !== 0
              ? [{ label: "Assigned to later months", cents: parts.laterAssignedCents, operator: "−" as const }] : []),
          ]}
          result={{ label: "Ready to Assign", cents: readyToAssign }} /> : null}
      </div>
      </div>
      {!unstarted ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Plan filters">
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
  onEditGroup: (groupId: string) => void;
  onAddCategory: (groupId: string) => void;
}

function PlanGrid({ groups, allCategories, month, selectedId, onSelect, onEditGroup, onAddCategory }: GroupActions & { groups: BudgetGroupPlan[]; allCategories: BudgetCategoryPlan[]; month: string; selectedId: string | null; onSelect: (id: string) => void }) {
  const count = groups.reduce((sum, group) => sum + group.categories.length, 0);
  // Ask whether anything exists, not `unstarted`: a card-only plan still has a row to filter.
  if (count === 0) {
    return allCategories.length === 0
      ? <EmptyState icon={FolderOpen} title="No categories yet." hint="Select Add group, then add categories to it." />
      : <EmptyState icon={ListFilter} title="No categories match this filter." hint="Select All to see every category." />;
  }
  return (
    <div className="w-full overflow-x-auto rounded-[1.25rem] border bg-card shadow-xs dark:shadow-none">
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="min-[42rem]:min-w-56">Category</TableHead>
            <TableHead className="w-32 text-right max-[42rem]:hidden">Assigned</TableHead>
            <TableHead className="w-32 text-right max-[54rem]:hidden">Spent</TableHead>
            <TableHead className="w-34 text-right">Available</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((group, index) => (
            <GroupRows key={group.groupId} band={GROUP_BANDS[index % GROUP_BANDS.length] ?? ""} group={group} categories={allCategories} month={month} selectedId={selectedId} onSelect={onSelect}
              onEditGroup={onEditGroup} onAddCategory={onAddCategory} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function GroupRows({ band, group, categories, month, selectedId, onSelect, onEditGroup, onAddCategory }: GroupActions & { band: string; group: BudgetGroupPlan; categories: BudgetCategoryPlan[]; month: string; selectedId: string | null; onSelect: (id: string) => void }) {
  const [collapsed, setCollapsed] = useState(false);
  const serverOwned = group.categories.length > 0 && group.categories.every((category) => category.isCreditCardPayment);
  const { assignedCents, activityCents, availableCents } = group.totals;
  return (
    <Fragment>
      <TableRow data-slot="plan-group" className={cn("group/plan-group font-semibold", band)}>
        <TableCell className="py-2.5">
          <span className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn("relative h-auto min-h-7 min-w-0 flex-1 justify-start rounded-none border-0 px-0 py-0 text-left font-semibold hover:bg-transparent aria-expanded:bg-transparent min-[54rem]:h-7", PLAN_TREE_INDENT)}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            <ChevronRight
              className={cn("absolute left-0 transition-transform", !collapsed && "rotate-90")}
              aria-hidden="true"
            />
            <span className="flex min-w-0 flex-col items-start min-[54rem]:flex-row min-[54rem]:items-center min-[54rem]:gap-2">
              <span data-slot="plan-group-name" className="whitespace-normal min-[54rem]:truncate">{group.groupName}</span>{" "}
              <small className="text-xs font-normal whitespace-nowrap text-muted-foreground min-[54rem]:truncate">
                {group.categories.some((category) => category.isCreditCardPayment) ? "Not spending · " : ""}
                {group.categories.length} {group.categories.length === 1 ? "category" : "categories"}
              </small>
            </span>
          </Button>
          {serverOwned ? null : <>
            <Button type="button" variant="ghost" size="icon-xs" aria-label={`Add a category to ${group.groupName}`} title="Add category"
              className="shrink-0 text-muted-foreground opacity-60 group-hover/plan-group:opacity-100 focus-visible:opacity-100"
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
        <TableCell className="py-2.5 text-right tabular-nums max-[42rem]:hidden"><span data-slot="plan-amount">{fmtCents(assignedCents)}</span></TableCell>
        <ActivityCell cents={activityCents} className="py-2.5" />
        <TableCell className={cn("py-2.5 text-right tabular-nums", availableCents < 0 && "text-money-out")}>
          <span data-slot="plan-amount">{fmtCentsSigned(availableCents)}</span>
        </TableCell>
      </TableRow>
      {!collapsed && group.categories.map((category) => (
        <CategoryRow key={category.categoryId} category={category} categories={categories} month={month} selected={category.categoryId === selectedId} onSelect={onSelect} />
      ))}
    </Fragment>
  );
}

function CategoryRow({ category, categories, month, selected, onSelect }: { category: BudgetCategoryPlan; categories: BudgetCategoryPlan[]; month: string; selected: boolean; onSelect: (id: string) => void }) {
  const [moveOpen, setMoveOpen] = useState(false);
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
      <TableCell className={cn("relative py-2 whitespace-normal", selected && "before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary")}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          id={categoryTriggerId(category.categoryId)}
          className={cn("relative h-auto min-h-7 w-full flex-col items-start gap-0.5 rounded-none border-0 px-0 py-0.5 text-left font-normal whitespace-normal min-[54rem]:flex-row min-[54rem]:items-center min-[54rem]:justify-between min-[54rem]:gap-3", PLAN_TREE_INDENT)}
          aria-pressed={selected}
          onClick={(event) => { event.stopPropagation(); onSelect(category.categoryId); }}
        >
          <span className="flex max-w-full min-w-0 items-center gap-2.5">
            <CategoryMark name={category.categoryName} icon={category.isCreditCardPayment ? CreditCard : undefined} className="absolute left-0" />
            <span data-slot="plan-category-name" className="max-w-full text-sm font-medium min-[54rem]:truncate">
              {category.categoryName}
            </span>
          </span>
          {note ? (
            <small data-slot="plan-category-note" className={cn("text-xs whitespace-nowrap",
              category.status === "overspent" ? "text-money-out" : category.status === "overspent_card" || category.status === "underfunded" ? "text-warning" : "text-muted-foreground")}>
              {note}
            </small>
          ) : category.upcomingCents > 0 ? (
            <small className="flex items-center gap-1 text-xs text-muted-foreground">
              <RotateCcw className="size-3" aria-hidden="true" /> {fmtCents(category.upcomingCents)} in bills ahead
            </small>
          ) : null}
        </Button>
        <SpendBar category={category} className="mt-1 ml-6" />
        <div className={cn("flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground min-[54rem]:hidden", PLAN_TREE_INDENT)}>
          <span className="flex items-center gap-1 min-[42rem]:hidden">Assigned <AssignedCell category={category} month={month} /></span>
          <span className="tabular-nums">Activity {fmtCentsSigned(category.activityCents)}</span>
        </div>
      </TableCell>
      <TableCell className="py-2 text-right tabular-nums max-[42rem]:hidden">
        <AssignedCell category={category} month={month} />
      </TableCell>
      <ActivityCell cents={category.activityCents} className="py-2" />
      <TableCell className="py-2 text-right">
        <MoveMoneyPopover open={moveOpen} onOpenChange={setMoveOpen} category={category} categories={categories} month={month}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto rounded-2xl border-0 p-0 hover:bg-transparent"
            onClick={(event) => event.stopPropagation()}
            aria-label={`Move money for ${category.categoryName}: ${STATUS_LABEL[category.status]}, ${fmtCentsSigned(category.availableCents)} available`}
          >
            <AvailablePill category={category} />
          </Button>
        </MoveMoneyPopover>
      </TableCell>
    </TableRow>
  );
}

function ActivityCell({ cents, className }: { cents: number; className?: string }) {
  return (
    <TableCell className={cn("text-right tabular-nums max-[54rem]:hidden", cents > 0 && "text-money-in", cents === 0 && "text-muted-foreground", className)}>
      <span data-slot="plan-amount">{fmtCentsSigned(cents)}</span>
    </TableCell>
  );
}

function PlanInspector({ anchor, categoryCount, visibleCount, filtered, plan }: {
  anchor: Date; categoryCount: number; visibleCount: number; filtered: boolean; plan: BudgetPlan;
}) {
  const { assignedCents, activityCents, availableCents } = plan.totals;
  const row = "flex items-baseline justify-between gap-3 border-b py-2.5";
  return (
    <aside className={INSPECTOR_LAYOUT} data-slot="plan-inspector" aria-label={`${monthTitle(anchor)} plan summary`}>
      <section className="flex flex-col gap-1 rounded-[1.25rem] border bg-card p-5 shadow-xs dark:shadow-none">
        <h2 className="sheet-title">{monthTitle(anchor)} summary</h2>
        {filtered ? <p className="pt-1 text-sm text-muted-foreground">{`Showing ${visibleCount} of ${categoryCount} categories. Totals cover all of them.`}</p> : null}
        <dl className="flex flex-col text-sm">
          <div className={row}><dt className="text-muted-foreground">Assigned</dt><dd className="tabular-nums">{fmtCents(assignedCents)}</dd></div>
          <div className={row}><dt className="text-muted-foreground">Spent</dt><dd className={cn("tabular-nums", activityCents > 0 && "text-money-in")}>{fmtCentsSigned(activityCents)}</dd></div>
          <div className={cn(row, "font-semibold")}><dt>Available</dt><dd className={cn("tabular-nums", availableCents < 0 && "text-money-out")}>{fmtCentsSigned(availableCents)}</dd></div>
        </dl>
        <h3 className="eyebrow pt-5" id="plan-targets-heading">Targets</h3>
        <dl className="flex flex-col text-sm" aria-labelledby="plan-targets-heading">
          <div className={row}><dt className="text-muted-foreground">Cost of this month</dt><dd className="tabular-nums">{fmtCents(plan.targetsNeededCents)}</dd></div>
          <div className={cn(row, "font-semibold", plan.underfundedCents > 0 && "text-warning")}><dt>Still needed</dt><dd className="tabular-nums">{fmtCents(plan.underfundedCents)}</dd></div>
        </dl>
        {plan.targetsNeededCents === 0 ? <p className="pt-2 text-sm text-muted-foreground">Select a category and create a target to see what each month costs.</p> : null}
        <Collapsible data-slot="inspector-defs" className="pt-2 text-sm">
          <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" />}>
            What these figures mean
            <ChevronDown data-icon="inline-end" className="transition-transform group-data-panel-open/button:rotate-180" aria-hidden="true" />
          </CollapsibleTrigger>
          <CollapsibleContent render={<dl className="mt-2 flex flex-col gap-2 text-muted-foreground" />}>
            <div><dt className="font-medium text-foreground">Ready to Assign</dt><dd>Money in bank and cash accounts that has no category yet.</dd></div>
            <div><dt className="font-medium text-foreground">Assigned</dt><dd>Money given to each category this month.</dd></div>
            <div><dt className="font-medium text-foreground">Spent</dt><dd>This month's spending minus refunds, plus money set aside for card bills.</dd></div>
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

function CategoryInspector({ category, month, readyToAssign, allCategories, variant = "panel", onClose, onEdit }: { category: BudgetCategoryPlan; month: string; readyToAssign: number; allCategories: BudgetCategoryPlan[]; variant?: "panel" | "sheet"; onClose?: () => void; onEdit: () => void }) {
  const [moveOpen, setMoveOpen] = useState(false);
  const note = categoryNote(category);
  return (
    <aside className={variant === "panel" ? INSPECTOR_LAYOUT : "flex flex-col gap-4"} data-slot={variant === "panel" ? "plan-inspector" : undefined} aria-label={`${category.categoryName} details`}>
      <section className={cn("flex flex-col gap-3", variant === "panel" && "rounded-[1.25rem] border bg-card p-5 shadow-xs dark:shadow-none")}>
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
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Carried over</dt><dd className="tabular-nums">{fmtCentsSigned(category.availableCents - category.assignedCents - category.activityCents)}</dd></div>
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Assigned this month</dt><dd className="tabular-nums">{fmtCents(category.assignedCents)}</dd></div>
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Spent this month</dt><dd className={cn("tabular-nums", category.activityCents > 0 && "text-money-in")}>{fmtCentsSigned(category.activityCents)}</dd></div>
          <div className="flex items-baseline justify-between gap-3 font-medium"><dt>Available</dt><dd className={cn("tabular-nums", category.availableCents < 0 && "text-money-out")}>{fmtCentsSigned(category.availableCents)}</dd></div>
          {category.upcomingCents > 0 ? (
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">Bills still ahead</dt>
              <dd className="tabular-nums">{fmtCents(category.upcomingCents)}</dd>
            </div>
          ) : null}
        </dl>
        {variant === "sheet" ? (
          moveOpen ? (
            <div className="border-t pt-3">
              <MoveMoneyForm category={category} categories={allCategories} month={month} onDone={() => setMoveOpen(false)} />
            </div>
          ) : (
            <Button type="button" variant="outline" className="self-start" onClick={() => setMoveOpen(true)}>
              <MoveRight data-icon="inline-start" aria-hidden="true" /> {isOverspent(category.status) ? "Cover overspending" : "Move money"}
            </Button>
          )
        ) : (
          <MoveMoneyPopover open={moveOpen} onOpenChange={setMoveOpen} category={category} categories={allCategories} month={month}>
            <Button type="button" variant="outline" className="self-start">
              <MoveRight data-icon="inline-start" aria-hidden="true" /> {isOverspent(category.status) ? "Cover overspending" : "Move money"}
            </Button>
          </MoveMoneyPopover>
        )}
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
  const commit = () => {
    if (committedRef.current) return;
    const reading = readMajorUnits(draft, { allowNegative: true, allowZero: true });
    if (!reading.ok) {
      toast.add({ title: majorUnitErrorText(reading.error, currencyMinorDigits()), type: "error" });
      return;
    }
    const cents = reading.minor;
    committedRef.current = true;
    setEditing(false);
    if (cents === category.assignedCents) return;
    const previousAssignedCents = category.assignedCents;
    assign.mutate({ categoryId: category.categoryId, month, assignedCents: cents }, { onSuccess: () => trackAssign({ categoryId: category.categoryId, month, previousAssignedCents, label: `Assigned ${fmtCents(cents)} to ${category.categoryName}` }), onError: (error) => toast.add({ title: error instanceof Error ? error.message : "Could not update the plan. Try again.", type: "error" }) });
  };
  if (editing) {
    return (
      <Input
        autoFocus
        className="h-7 w-28 text-right tabular-nums"
        type="text"
        inputMode="decimal"
        aria-label={`Assigned to ${category.categoryName}`}
        value={draft}
        onClick={(event) => event.stopPropagation()}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); commit(); }
          if (event.key === "Escape") { event.preventDefault(); committedRef.current = true; setEditing(false); }
        }}
      />
    );
  }
  const savingCents = assign.isPending ? assign.variables.assignedCents : null;
  const shownCents = savingCents ?? category.assignedCents;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn("rounded-sm border-0 px-0 font-normal tabular-nums", shownCents === 0 && "text-muted-foreground")}
      aria-label={`${savingCents === null ? "Edit assigned amount" : "Saving"} for ${category.categoryName}: ${fmtCents(shownCents)}`}
      aria-busy={savingCents !== null || undefined}
      disabled={savingCents !== null}
      onClick={(event) => { event.stopPropagation(); committedRef.current = false; setDraft(formatMajorUnits(category.assignedCents)); setEditing(true); }}
    >
      {savingCents !== null ? <Spinner aria-hidden="true" /> : null}
      <span data-slot="plan-amount">{fmtCents(shownCents)}</span>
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
