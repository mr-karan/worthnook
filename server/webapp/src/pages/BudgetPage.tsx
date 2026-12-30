import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowDownUp, ArrowRight, Calculator, ChevronDown, ChevronLeft, ChevronRight, CreditCard, FolderOpen, FolderPlus, ListFilter, MoveRight, Pencil, Plus, RotateCcw, Search, X } from "lucide-react";
import { Link, useLocation, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";

import { type BudgetCategoryPlan, type BudgetGroupPlan, type BudgetPlan, useAssignBudget, useBudgetPlan } from "@/api/budget";
import { invalidateLedger, useBootstrap } from "@/api/ledger";
import { isReviewLink, parseReview } from "@/api/planning";
import { useUncategorisedSpending } from "@/api/transactions";
import { AmountPreview } from "@/components/AmountPreview";
import { BalanceEquation } from "@/components/BalanceEquation";
import { CategoryMark } from "@/components/CategoryMark";
import { ConflictDialog } from "@/components/ConflictDialog";
import { ColumnAmount, Figure, MoneyColumns } from "@/components/Figure";
import { EmptyState, ErrorState } from "@/components/states";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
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
import { ApiError } from "@/lib/api";
import { conflictTitle } from "@/lib/conflict";
import { currencyMinorDigits, fmtCents, fmtExact, moneyColumn, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import { cn } from "cn";
import { useUndo } from "@/undo/UndoProvider";
import { ArrangePlan } from "./budget/ArrangePlan";
import { AutoAssignMenu } from "./budget/AutoAssignMenu";
import type { Account, Category, CategoryGroup } from "@/lib/types";
import { type CategoryEdit, CategoryEditor } from "./budget/CategoryEditor";
import { HiddenCategories, useShowAgain } from "./budget/HiddenCategories";
import { PlanReview, type Review } from "./budget/PlanReview";
import { countFilters, filterGroups, listedGroups, type PlanFilter } from "./budget/planUtils";
import { AvailablePill, STATUS_LABEL, UNBACKED_LABEL, categoryNote, isOverspent } from "./budget/planStatus";
import { SpendBar } from "./budget/SpendBar";
import { TargetCard } from "./budget/TargetCard";

const PLAN_STACKED_QUERY = "(width < 82rem)";
const PLAN_TREE_INDENT = "ps-9";
const INSPECTOR_LAYOUT = "flex flex-col gap-4 min-[82rem]:col-start-2 min-[82rem]:row-start-1 min-[82rem]:row-span-3 min-[82rem]:sticky min-[82rem]:top-6 min-[82rem]:[align-self:start] min-[82rem]:max-h-[calc(100dvh-3rem)] min-[82rem]:overflow-y-auto min-[82rem]:overscroll-contain min-[82rem]:transform-gpu";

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
  const [arranging, setArranging] = useState(false);
  const [newGroup, setNewGroup] = useState<string | null>(null);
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
  const shownGroups = useMemo(() => listedGroups(allGroups), [allGroups]);
  const shownCategories = useMemo(() => shownGroups.flatMap((group) => group.categories), [shownGroups]);
  const statusCounts = useMemo(() => countFilters(shownCategories), [shownCategories]);
  const selected = allCategories.find((category) => category.categoryId === selectedId) ?? null;
  const visibleGroups = useMemo(() => filterGroups(shownGroups, statusFilter, term), [shownGroups, statusFilter, term]);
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
    if (previous) focusInPlace(document.getElementById(categoryTriggerId(previous)));
  }, [selectedId]);

  // A new group is empty, so its next step is its first category.
  useEffect(() => {
    if (!newGroup || edit) return;
    const add = document.getElementById(addCategoryId(newGroup));
    if (!add) return;
    add.scrollIntoView({ block: "center" });
    add.focus();
    setNewGroup(null);
  }, [newGroup, edit, launch.data]);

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

  const badMonth = rawMonth !== null && !isMonthKey(rawMonth) && launch.isSuccess;
  useEffect(() => {
    if (!badMonth) return;
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("month");
      return next;
    }, { replace: true });
    toast.add({ title: "The month in this link is not valid, so this is the current month." });
  }, [badMonth, setSearchParams]);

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
  const offPlan = userGroups.filter(group => !shownGroups.some(row => row.groupId === group.id));
  const firstGroup = groups[0] ?? userGroups[0];
  const accounts = launch.data?.accounts ?? [];
  const cardBalances = new Map(current ? Object.entries(launch.data?.cardCategories ?? {}).flatMap(([categoryId, accountId]) => {
    const card = accounts.find(account => account.id === accountId);
    return card ? [[categoryId, card.balanceCents] as const] : [];
  }) : []);
  const short = plan.readyToAssign < 0;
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
  const categoriesIn = (groupId: string) => (launch.data?.categories ?? []).filter(category => category.groupId === groupId && !category.hidden);
  const hidden = (launch.data?.hiddenCategories ?? []).filter(category => !shownCategories.some(row => row.categoryId === category.id));
  const arrangeable = shownGroups.filter(group => !isCardPaymentGroupId(allGroups, group.groupId));
  const editSelected = () => selected && setEdit({ kind: "category", groupId: groupOf(allGroups, selected.categoryId), category: { id: selected.categoryId, name: selected.categoryName, hidden: selected.hidden } });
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
                {arrangeable.length > 0 && <DropdownMenuItem onClick={() => setArranging(true)}>
                  <ArrowDownUp /> Change order
                </DropdownMenuItem>}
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
          accounts={accounts}
        />
        <div
          className={cn("grid gap-5", (!unstarted || selected !== null) && "min-[82rem]:grid-cols-[minmax(0,1fr)_18.5rem]")}
        >
          <section className="min-w-0 min-[82rem]:col-start-1" aria-label={`${monthTitle(anchor)} plan`}>
            <PlanGrid key={month} filtered={filtered} onClearFilters={clearFilters} groups={visibleGroups} allCategories={shownCategories} onMove={move} month={month} selectedId={selectedId} onSelect={selectCategory}
              short={short} cardBalances={cardBalances} hasEmptyGroup={offPlan.some(group => !group.isIncome)} onAddGroup={() => setEdit({ kind: "group", group: null })}
              onEditGroup={(groupId) => { const group = editableGroup(groupId); if (group) setEdit({ kind: "group", group }); }}
              onAddCategory={(groupId) => setEdit({ kind: "category", groupId, category: null })} />
            {!filtered && offPlan.map(group => <OffPlanGroup key={group.id} group={group} categories={categoriesIn(group.id)} hasHidden={hidden.some(category => category.groupId === group.id)} onEdit={setEdit} />)}
            {!filtered && <HiddenCategories categories={hidden} rows={allCategories} />}
          </section>
          {selected && !stacked
            ? <CategoryInspector key={`${month}-${selected.categoryId}`} category={selected} month={month} readyToAssign={plan.readyToAssign} balanceCents={cardBalances.get(selected.categoryId)} onMove={move} onClose={closeCategoryInspector}
                onEdit={editSelected} />
            : !unstarted
              ? <PlanInspector
                  anchor={anchor}
                  categoryCount={shownCategories.length}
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
            <div className="flex-1 overflow-y-auto overscroll-contain px-6">
              <CategoryInspector key={`${month}-${selected.categoryId}`} variant="sheet" category={selected} month={month} readyToAssign={plan.readyToAssign} balanceCents={cardBalances.get(selected.categoryId)} onMove={move}
                onEdit={editSelected} />
            </div>
            <SheetFooter>
              <Button variant="outline" className="w-full" onClick={closeCategoryInspector}>Back to plan</Button>
            </SheetFooter>
            {dialog}
          </SheetContent>
        </Sheet>
      ) : dialog}
      {arranging ? <ArrangePlan groups={arrangeable} onClose={() => setArranging(false)} /> : null}
      {edit ? <CategoryEditor edit={edit} month={month} groups={userGroups} onGroupCreated={setNewGroup} onClose={() => {
        if (edit.kind === "category" && edit.category) setSelectedId(null);
        setEdit(null);
      }} /> : null}
    </>
  );
}

const addCategoryId = (groupId: string) => `add-category-${groupId}`;

/** A group the plan table has no row for: one with no categories to show, or income, which has nothing to assign. */
function OffPlanGroup({ group, categories, hasHidden, onEdit }: { group: CategoryGroup; categories: Category[]; hasHidden: boolean; onEdit: (edit: CategoryEdit) => void }) {
  return (
    <section aria-label={group.name} className="mt-4 flex flex-col gap-2 surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold wrap-anywhere">{group.name}</h3>
        <div className="flex gap-1">
          <Button id={addCategoryId(group.id)} variant="outline" size="sm" aria-label={`Add a category to ${group.name}`} onClick={() => onEdit({ kind: "category", groupId: group.id, category: null })}><Plus aria-hidden="true" /> Add category</Button>
          <Button variant="ghost" size="sm" aria-label={`Edit group ${group.name}`} onClick={() => onEdit({ kind: "group", group })}><Pencil aria-hidden="true" /> Edit</Button>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{group.isIncome ? "Income goes to Ready to Assign, so there is nothing to assign here." : hasHidden ? "All its categories are hidden." : "No categories yet."}</p>
      {categories.length > 0 && <ul className="flex flex-wrap gap-2">{categories.map(category => <li key={category.id}>
        <Button variant="quiet" size="sm" aria-label={`Edit ${category.name}`} onClick={() => onEdit({ kind: "category", groupId: group.id, category: { id: category.id, name: category.name } })}>{category.name}</Button>
      </li>)}</ul>}
    </section>
  );
}

function groupOf(groups: BudgetGroupPlan[], categoryId: string): string {
  return groups.find((group) => group.categories.some((category) => category.categoryId === categoryId))?.groupId ?? "";
}

/** The card payment group is the server's; its envelopes follow the card accounts. */
function isCardPaymentGroupId(groups: BudgetGroupPlan[], groupId: string): boolean {
  return groups.some((group) => group.groupId === groupId && group.categories.length > 0 && group.categories.every((category) => category.isCreditCardPayment));
}

function readyToAssignWords({ readyToAssign, readyToAssignParts: { cashCents } }: BudgetPlan, unstarted: boolean): { label: string; hint: string } {
  if (readyToAssign < 0 && readyToAssign === cashCents) return { label: "Accounts are below zero", hint: "The next money that comes in covers this first." };
  if (readyToAssign > 0) return { label: "Ready to Assign", hint: "Assign this money to categories." };
  if (readyToAssign < 0) return {
    label: "Assigned more than you have",
    hint: cashCents < 0 ? `Your accounts are ${fmtCents(-cashCents)} below zero. The rest is set aside in categories.` : "Take money back from a category.",
  };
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

const TERMS = "What do these words mean?";

function BudgetTerms() {
  return (
    <details className={HERO_DETAILS}>
      <summary className={HERO_SUMMARY}>{TERMS}</summary>
      <dl className="mt-2 flex flex-col gap-2 text-muted-foreground">
        <div><dt className="font-medium text-foreground">Ready to Assign</dt><dd>Money in bank and cash accounts that has no category yet.</dd></div>
        <div><dt className="font-medium text-foreground">Assigned</dt><dd>Money given to each category this month.</dd></div>
        <div><dt className="font-medium text-foreground">Activity</dt><dd>Changes from purchases, refunds and card payments, including money reserved for the card bill.</dd></div>
        <div><dt className="font-medium text-foreground">Available</dt><dd>What each category holds now, including money carried over from earlier months.</dd></div>
        <div><dt className="font-medium text-foreground">Overspent</dt><dd>Cash overspending resets next month and comes out of Ready to Assign. Overspending on a card resets too, but stays as card debt.</dd></div>
        <div><dt className="font-medium text-foreground">Cost of this month</dt><dd>What all targets ask for this month.</dd></div>
        <div><dt className="font-medium text-foreground">Still needed</dt><dd>What the targets ask for beyond this month’s assignments.</dd></div>
      </dl>
    </details>
  );
}

const HERO_DETAILS = "max-w-full text-sm open:w-full open:rounded-lg open:bg-background open:p-3 open:text-foreground";
const HERO_SUMMARY = "focus-ring cursor-pointer rounded-sm hover:underline active:opacity-75 content-center @max-md/page:min-h-(--touch)";

/** Each term reads as money added or taken away, never as a negative amount taken away. */
function HowItAddsUp({ plan, accounts }: { plan: BudgetPlan; accounts: Account[] }) {
  const [open, setOpen] = useState(false);
  const { readyToAssign, readyToAssignParts: parts, period } = plan;
  const spent = useUncategorisedSpending(accounts.filter(account => account.kind !== "credit_card").map(account => account.id), period.endDate, open).data;
  const taken = (label: string, cents: number, negativeLabel = label) =>
    cents < 0 ? { label: negativeLabel, cents: -cents, operator: "+" as const } : { label, cents, operator: "−" as const };
  return (
    <details className={HERO_DETAILS} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className={HERO_SUMMARY}>How it adds up</summary>
      <BalanceEquation size="inline" label="How Ready to Assign adds up"
        terms={[
          { label: "Bank and cash", cents: parts.cashCents },
          taken("Available in categories", parts.availableCents, "Overspent in categories"),
          ...(parts.creditOverspentCents !== 0 ? [taken("Card overspending", parts.creditOverspentCents)] : []),
          ...(parts.laterAssignedCents !== 0 ? [taken("Assigned to later months", parts.laterAssignedCents, "Taken back in later months")] : []),
        ]}
        result={{ label: "Ready to Assign", cents: readyToAssign }} />
      {spent && spent.uncategorizedCount > 0 && <p className="mt-2 text-muted-foreground">
        Bank and cash is already lower by <span className="whitespace-nowrap">{fmtCents(Math.abs(spent.outflowCents))}</span> spent without a category.{" "}
        <Link className="text-primary underline" to="/transactions?uncat=1&flow=out&range=all">Choose categories</Link>
      </p>}
    </details>
  );
}

/** Keeps the figure in sight while its panel is scrolled away. The panel is the one a screen reader reads. */
function RemainingBar({ hero, label, cents }: { hero: RefObject<HTMLDivElement | null>; label: string; cents: number }) {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!hero.current || typeof IntersectionObserver === "undefined") return;
    const seen = new IntersectionObserver(([entry]) => setAway(!entry!.isIntersecting));
    seen.observe(hero.current);
    return () => seen.disconnect();
  }, [hero]);
  if (!away) return null;
  return (
    <div aria-hidden="true" className="sticky top-0 z-toolbar -mb-3 h-0">
      <p className={cn("mx-auto flex w-fit max-w-full items-baseline gap-2 rounded-b-xl border bg-popover px-4 py-1.5 text-sm shadow-md", cents < 0 && "text-money-out")}>
        <span className="min-w-0 truncate">{label}</span>
        <strong className="whitespace-nowrap tabular-nums">{fmtCents(cents)}</strong>
      </p>
    </div>
  );
}

function PlanToolbar({ anchor, addMenu, plan, search, onSearch, statusCounts, statusFilter, onShiftMonth, onToggleFilter, onClearFilters, onReview, unstarted, accounts }: {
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
  accounts: Account[];
}) {
  const { month, readyToAssign, period } = plan;
  const hero = useRef<HTMLDivElement>(null);
  const words = readyToAssignWords(plan, unstarted);
  const chips: { filter: PlanFilter; label: string }[] = [
    { filter: "overspent", label: `${statusCounts.overspent} overspent` },
    { filter: "underfunded", label: `${statusCounts.underfunded} ${statusCounts.underfunded === 1 ? "needs" : "need"} money` },
  ];
  return (<>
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
      <div ref={hero} data-slot="ready-to-assign" data-state={readyToAssign > 0 ? "pos" : readyToAssign < 0 ? "neg" : "zero"}
        className={cn("flex flex-wrap items-center gap-x-2 gap-y-2 p-4 @max-md/page:justify-between @max-md/page:gap-y-0 @md/page:gap-x-8 @2xl/page:p-6",
          readyToAssign < 0 ? "rounded-2xl bg-money-out-soft text-foreground" : "lead valley")}>
        <div className="flex min-w-0 flex-col gap-1">
          <span className={cn("eyebrow", readyToAssign >= 0 && "text-panel-muted")}>{words.label}</span>
          <strong className="text-figure-lead"><Figure cents={readyToAssign} /></strong>
        </div>
        <div className="flex min-w-0 flex-col items-start gap-2 text-sm @max-md/page:contents has-[details[open]]:basis-full">
          {!unstarted && readyToAssign > 0
            ? <Button variant="panel" size="sm" onClick={() => onReview({ kind: "payday" })}>Plan this money <ArrowRight className="@max-md/page:hidden" aria-hidden="true" /></Button>
            : <span className={cn("font-medium", "@max-md/page:basis-full", !unstarted && readyToAssign >= 0 && "@max-md/page:hidden")}>{words.hint}</span>}
          {!unstarted && <div className="flex max-w-full flex-wrap gap-x-4 has-[details[open]]:gap-y-2 @max-md/page:basis-full has-[details[open]]:w-full">
            <HowItAddsUp plan={plan} accounts={accounts} />
            <BudgetTerms />
          </div>}
        </div>
      </div>
      {!unstarted ? (
        <div className="plan-filters flex flex-wrap items-center gap-1" role="group" aria-label="Plan filters">
          <label className="relative order-last ms-auto flex min-w-0 items-center">
            <Search className="pointer-events-none absolute start-3 size-4 text-muted-foreground" aria-hidden="true" />
            <Input variant="search" className="w-9 @xl/page:w-60" type="search" placeholder="Find a category or group" aria-label="Find a category or group"
              value={search} onChange={(event) => onSearch(event.target.value)} />
          </label>
          <Button variant="filter" size="filter" aria-pressed={statusFilter === null} onClick={onClearFilters}>
            All
          </Button>
          {chips.map((chip) => (
            <Button
              key={chip.filter}
              variant="filter"
              size="filter"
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
    {!unstarted && <RemainingBar hero={hero} label={words.label} cents={readyToAssign} />}
  </>);
}

interface GroupActions {
  short: boolean;
  cardBalances: Map<string, number>;
  onMove: (category: BudgetCategoryPlan) => void;
  onEditGroup: (groupId: string) => void;
  onAddCategory: (groupId: string) => void;
}

function PlanGrid({ hasEmptyGroup, onAddGroup, onMove, short, cardBalances, filtered, onClearFilters, groups, allCategories, month, selectedId, onSelect, onEditGroup, onAddCategory }: GroupActions & { hasEmptyGroup: boolean; onAddGroup: () => void; filtered: boolean; onClearFilters: () => void; groups: BudgetGroupPlan[]; allCategories: BudgetCategoryPlan[]; month: string; selectedId: string | null; onSelect: (id: string) => void }) {
  // Ask whether anything exists, not `unstarted`: a card-only plan still has a row to filter.
  if (groups.length === 0) {
    // An empty group shows its own Add category button.
    if (hasEmptyGroup && !filtered) return null;
    return allCategories.length === 0
      ? <EmptyState icon={FolderOpen} title="No categories yet." hint="Start with a group, such as Home. Then add categories to it." action={{ label: "Add group", onClick: onAddGroup }} />
      : <EmptyState icon={ListFilter} title="No categories match this filter." action={{ label: "Clear filters", onClick: onClearFilters }} />;
  }
  const rows = groups.flatMap(group => [...group.categories, group.totals]);
  const formats = {
    assigned: moneyColumn(rows.map(row => row.assignedCents)),
    activity: moneyColumn(rows.map(row => row.activityCents)),
    available: moneyColumn(rows.map(row => row.availableCents)),
  };
  const longest = {
    assigned: Math.max(...rows.map(row => formats.assigned(row.assignedCents).length)),
    activity: Math.max(...rows.map(row => formats.activity(row.activityCents).length)),
    available: Math.max(...rows.map(row => formats.available(row.availableCents).length)),
  };
  // The table is fixed, so a column has to be told how wide its longest amount is.
  const width = (column: keyof typeof longest) => ({ width: `max(7rem, ${longest[column] * 0.55 + 2.5}rem)` });
  return (
    <MoneyColumns value={formats}>
    <div data-wide={Math.max(...Object.values(longest)) > 11 || undefined} className="group/plan @container/plan surface w-full overflow-clip shadow-xs">
      <Table label="Plan by category" className="plan-table table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className="content-center @[34rem]/plan:min-w-56">Category</TableHead>
            <TableHead numeric style={width("assigned")} className="@max-[34rem]/plan:hidden">Assigned</TableHead>
            <TableHead numeric style={width("activity")} className="@max-[40rem]/plan:hidden group-data-wide/plan:@max-[54rem]/plan:hidden">Activity</TableHead>
            <TableHead numeric style={width("available")} className="content-center">Available</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((group) => (
            <GroupRows key={`${group.groupId}-${filtered}`} filtered={filtered} group={group} short={short} cardBalances={cardBalances} onMove={onMove} month={month} selectedId={selectedId} onSelect={onSelect}
              onEditGroup={onEditGroup} onAddCategory={onAddCategory} />
          ))}
        </TableBody>
      </Table>
    </div>
    </MoneyColumns>
  );
}

function GroupRows({ short, cardBalances, filtered, group, onMove, month, selectedId, onSelect, onEditGroup, onAddCategory }: GroupActions & { filtered: boolean; group: BudgetGroupPlan; month: string; selectedId: string | null; onSelect: (id: string) => void }) {
  const [collapsed, setCollapsed] = useState(false);
  const serverOwned = group.categories.length > 0 && group.categories.every((category) => category.isCreditCardPayment);
  const { assignedCents, activityCents, availableCents } = group.totals;
  return (
    <Fragment>
      <TableRow data-slot="plan-group" variant="group" className="group/plan-group">
        <TableCell className="py-2.5 pointer-coarse:py-1 group-data-wide/plan:@max-[24rem]/plan:col-span-2">
          <span className="flex items-center gap-1">
            <Button
              type="button"
              variant="bare"
              size="bare"
              className="relative min-h-7 min-w-0 flex-1 basis-20"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              <ChevronRight
                className={cn("absolute start-0 transition-transform", !collapsed && "rotate-90")}
                aria-hidden="true"
              />
              <span className={cn("flex min-w-0 flex-wrap items-baseline gap-x-2 font-semibold", PLAN_TREE_INDENT)}>
                <span data-slot="plan-group-name" className="line-clamp-2 wrap-anywhere whitespace-normal">{group.groupName}</span>{" "}
                <small className="text-xs font-normal whitespace-normal text-muted-foreground @max-[28rem]/plan:sr-only">
                  {group.categories.some((category) => category.isCreditCardPayment) ? "Not spending · " : ""}
                  {group.categories.length} {group.categories.length === 1 ? "category" : "categories"}
                </small>
              </span>
            </Button>
            {serverOwned ? null : <>
              <Button type="button" variant="quiet" size="icon-xs" aria-label={`Add a category to ${group.groupName}`} title="Add category"
                className="opacity-60 group-hover/plan-group:opacity-100 focus-visible:opacity-100 @max-[20rem]/plan:hidden"
                onClick={() => onAddCategory(group.groupId)}>
                <Plus aria-hidden="true" />
              </Button>
              <Button type="button" variant="quiet" size="icon-xs" aria-label={`Edit group ${group.groupName}`} title="Edit group"
                className="opacity-60 group-hover/plan-group:opacity-100 focus-visible:opacity-100"
                onClick={() => onEditGroup(group.groupId)}>
                <Pencil aria-hidden="true" />
              </Button>
            </>}
          </span>
        </TableCell>
        {filtered ? <TableCell colSpan={3} /> : <>
          <TableCell numeric className="@max-[34rem]/plan:hidden"><span data-slot="plan-amount"><ColumnAmount column="assigned" cents={assignedCents} /></span></TableCell>
          <ActivityCell cents={activityCents} />
          <TableCell numeric className="group-data-wide/plan:@max-[24rem]/plan:col-start-2 group-data-wide/plan:@max-[24rem]/plan:pt-0">
            <span data-slot="plan-amount" className={availableCents < 0 ? "text-money-out" : undefined}><ColumnAmount column="available" cents={availableCents} /></span>
          </TableCell>
        </>}
      </TableRow>
      {!collapsed && group.categories.map((category) => (
        <CategoryRow key={category.categoryId} category={category} short={short} balanceCents={cardBalances.get(category.categoryId)} onMove={onMove} month={month} selected={category.categoryId === selectedId} onSelect={onSelect} />
      ))}
    </Fragment>
  );
}

function CategoryRow({ category, short, balanceCents, onMove, month, selected, onSelect }: { category: BudgetCategoryPlan; short: boolean; balanceCents: number | undefined; onMove: GroupActions["onMove"]; month: string; selected: boolean; onSelect: (id: string) => void }) {
  const note = categoryNote(category);
  return (
    <TableRow
      data-slot="plan-category"
      data-selected={selected || undefined}
      data-status={category.status}
      aria-current={selected ? "true" : undefined}
      variant="choice"
      className="cursor-pointer"
      onClick={() => onSelect(category.categoryId)}
    >
      <TableCell className="py-2 whitespace-normal pointer-coarse:py-1 group-data-wide/plan:@max-[24rem]/plan:col-span-2">
        <Button
          type="button"
          variant="bare"
          size="bare"
          id={categoryTriggerId(category.categoryId)}
          className="relative min-h-7 w-full scroll-my-14"
          aria-pressed={selected}
          onClick={(event) => { event.stopPropagation(); onSelect(category.categoryId); }}
        >
          <span className={cn("flex min-w-0 flex-col items-start", PLAN_TREE_INDENT)}>
          <span className="flex max-w-full min-w-0 items-center gap-2.5">
            <CategoryMark name={category.categoryName} icon={category.isCreditCardPayment ? CreditCard : undefined} className="absolute start-0 size-7 rounded-lg bg-primary/8 p-1.5 text-primary" />
            <span data-slot="plan-category-name" className="line-clamp-2 max-w-full wrap-anywhere text-sm font-semibold">
              {category.categoryName}
            </span>
            {category.hidden ? <Badge variant="secondary">Hidden</Badge> : null}
          </span>
          {note ? (
            <small data-slot="plan-category-note" className={cn("text-xs whitespace-normal",
              category.status === "overspent" ? "text-money-out" : category.status === "overspent_card" || category.status === "underfunded" ? "text-warning" : "text-muted-foreground")}>
              {note}
            </small>
          ) : balanceCents !== undefined && balanceCents < 0 ? (
            <small className="text-xs text-muted-foreground">Owed {fmtCents(-balanceCents)}</small>
          ) : category.upcomingCents > 0 ? (
            <small className="flex items-center gap-1 text-xs text-muted-foreground">
              <RotateCcw className="size-3" aria-hidden="true" /> {fmtCents(category.upcomingCents)} in unpaid bills
            </small>
          ) : null}
          </span>
        </Button>
        <div className="ps-9 text-xs text-muted-foreground tabular-nums @max-[34rem]/plan:hidden @[40rem]/plan:hidden group-data-wide/plan:@[40rem]/plan:block group-data-wide/plan:@[54rem]/plan:hidden">
          Activity {fmtCents(category.activityCents)}
        </div>
      </TableCell>
      <TableCell numeric className="py-2 @max-[34rem]/plan:col-start-1 @max-[34rem]/plan:row-start-2 @max-[34rem]/plan:pbs-0 @max-[34rem]/plan:ps-4">
        <div className="flex flex-wrap items-center justify-end gap-1 @max-[34rem]/plan:justify-start">
          <span className="text-xs text-muted-foreground @[34rem]/plan:hidden">Assigned</span>
          <AssignedCell category={category} month={month} />
        </div>
      </TableCell>
      <ActivityCell cents={category.activityCents} category={category} />
      <TableCell numeric className="py-2 @max-[34rem]/plan:col-start-2 @max-[34rem]/plan:row-span-2 @max-[34rem]/plan:row-start-1 group-data-wide/plan:@max-[24rem]/plan:row-span-1 group-data-wide/plan:@max-[24rem]/plan:row-start-2 group-data-wide/plan:@max-[20rem]/plan:row-start-3 group-data-wide/plan:@max-[20rem]/plan:pt-0">
        <Button
          type="button"
          variant="bare"
          size="bare"
          className="max-w-full"
          onClick={(event) => { event.stopPropagation(); onMove(category); }}
          aria-label={`Move money for ${category.categoryName}: ${short && category.status === "funded" ? UNBACKED_LABEL : STATUS_LABEL[category.status]}, ${fmtExact(category.availableCents)} available`}
        >
          <AvailablePill category={category} short={short} />
        </Button>
      </TableCell>
    </TableRow>
  );
}

function ActivityCell({ cents, category }: { cents: number; category?: BudgetCategoryPlan }) {
  return (
    <TableCell numeric className="relative @max-[40rem]/plan:hidden group-data-wide/plan:@max-[54rem]/plan:hidden">
      <span data-slot="plan-amount" className={cents > 0 ? "text-money-in" : cents === 0 ? "text-muted-foreground" : undefined}><ColumnAmount column="activity" cents={cents} /></span>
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
      <section className="flex flex-col surface gap-1 p-4 shadow-xs dark:shadow-none">
        <h2 className="sheet-title">Plan summary</h2>
        {filtered ? <p className="pt-1 text-sm text-muted-foreground">{`Showing ${visibleCount} of ${categoryCount} categories. Totals cover all of them.`}</p> : null}
        <dl className="flex flex-col text-sm">
          <div className={row}><dt className="text-muted-foreground">Assigned</dt><dd className="tabular-nums">{format(assignedCents)}</dd></div>
          <div className={row}><dt className="text-muted-foreground">Activity</dt><dd className={cn("tabular-nums", activityCents > 0 && "text-money-in")}>{format(activityCents)}</dd></div>
          <div className={cn(row, "font-semibold")}><dt>Available</dt><dd className={cn("tabular-nums", availableCents < 0 && "text-money-out")}>{format(availableCents)}</dd></div>
        </dl>
        <h3 className="eyebrow mbs-4" id="plan-targets-heading">Targets</h3>
        {plan.targetsNeededCents > 0 && <progress className="funding-progress my-2" aria-label="Monthly targets funded"
          max={plan.targetsNeededCents} value={Math.max(0, plan.targetsNeededCents - plan.underfundedCents)} />}
        <dl className="flex flex-col text-sm" aria-labelledby="plan-targets-heading">
          <div className={row}><dt className="text-muted-foreground">Cost of this month</dt><dd className="tabular-nums">{format(plan.targetsNeededCents)}</dd></div>
          <div className={cn(row, "font-semibold", plan.underfundedCents > 0 && "text-warning")}><dt>Still needed</dt><dd className="tabular-nums">{format(plan.underfundedCents)}</dd></div>
        </dl>
        {plan.targetsNeededCents === 0 ? <p className="pt-2 text-sm text-muted-foreground">Select a category and create a target to see what each month costs.</p> : null}
      </section>
    </aside>
  );
}

function CategoryInspector({ category, month, readyToAssign, balanceCents, onMove, variant = "panel", onClose, onEdit }: { category: BudgetCategoryPlan; month: string; readyToAssign: number; balanceCents: number | undefined; onMove: GroupActions["onMove"]; variant?: "panel" | "sheet"; onClose?: () => void; onEdit: () => void }) {
  const { showAgain, isPending: showing } = useShowAgain();
  const carried = category.availableCents - category.assignedCents - category.activityCents;
  const format = moneyColumn([carried, category.assignedCents, category.activityCents, category.availableCents, category.upcomingCents]);
  const note = categoryNote(category);
  return (
    <aside className={variant === "panel" ? INSPECTOR_LAYOUT : "flex flex-col gap-4"} data-slot={variant === "panel" ? "plan-inspector" : undefined} aria-label={`${category.categoryName} details`}>
      <section className={cn("flex flex-col gap-3", variant === "panel" && "surface p-4 shadow-xs dark:shadow-none")}>
        {variant === "sheet" ? null : (
          <div className="flex items-start justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <p className="eyebrow">Category details</p>
              <h2 className="sheet-title">{category.categoryName}</h2>
            </div>
            <div className="flex items-center">
              {category.isCreditCardPayment ? null : (
                <Button variant="ghost" size="icon-sm" aria-label={`Rename, hide or delete ${category.categoryName}`} onClick={onEdit}>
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
            {category.isCreditCardPayment && !category.targetProgress?.toGoCents ? "Card payment · not spending" : note ?? STATUS_LABEL[category.status]}
          </p>
          <AvailablePill category={category} short={readyToAssign < 0} />
        </div>
        <dl className="flex flex-col gap-1.5 text-sm">
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Carried over</dt><dd className="tabular-nums">{format(carried)}</dd></div>
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Assigned this month</dt><dd className="tabular-nums">{format(category.assignedCents)}</dd></div>
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Activity this month</dt><dd className={cn("tabular-nums", category.activityCents > 0 && "text-money-in")}>{format(category.activityCents)}</dd></div>
          <div className="flex items-baseline justify-between gap-3 font-medium"><dt>Available</dt><dd className={cn("tabular-nums", category.availableCents < 0 && "text-money-out")}>{format(category.availableCents)}</dd></div>
          {balanceCents !== undefined && balanceCents < 0 ? (
            <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Owed on the card</dt><dd className="tabular-nums">{fmtCents(-balanceCents)}</dd></div>
          ) : null}
          {category.upcomingCents > 0 ? (
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-muted-foreground">Unpaid bills</dt>
              <dd className="tabular-nums">{format(category.upcomingCents)}</dd>
            </div>
          ) : null}
        </dl>
        <Button type="button" variant="outline" className="self-start" onClick={() => onMove(category)}>
          <MoveRight data-icon="inline-start" aria-hidden="true" /> {isOverspent(category.status) ? "Cover overspending" : "Move money"}
        </Button>
      </section>
      {category.hidden ? <Button type="button" variant="outline" className="self-start" disabled={showing}
        onClick={() => showAgain({ id: category.categoryId, name: category.categoryName })}>Show again</Button>
        : <TargetCard category={category} month={month} readyToAssign={readyToAssign} owedCents={balanceCents === undefined ? undefined : Math.max(0, -balanceCents)} />}
      {variant === "sheet" && !category.isCreditCardPayment ? (
        <Button type="button" variant="ghost" className="self-start" onClick={onEdit}>
          <Pencil data-icon="inline-start" aria-hidden="true" /> Rename, hide or delete
        </Button>
      ) : null}
    </aside>
  );
}

/** The browser would put a control that is out of view in the middle of the screen, and the row just edited off it. */
function focusInPlace(element: HTMLElement | null | undefined) {
  element?.focus({ preventScroll: true });
  element?.scrollIntoView({ block: "nearest", behavior: "instant" });
}

function AssignedCell({ category, month }: { category: BudgetCategoryPlan; month: string }) {
  const assign = useAssignBudget();
  const { trackAssign } = useUndo();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState("");
  // What was assigned when editing began. The figure can change on another device meanwhile.
  const [opened, setOpened] = useState(0);
  const [conflict, setConflict] = useState<{ assignedCents: number; title: string } | null>(null);
  const client = useQueryClient();
  const committedRef = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const focusCategory = () => focusInPlace(document.getElementById(categoryTriggerId(category.categoryId)));
  useLayoutEffect(() => { if (editing) focusInPlace(input.current); }, [editing]);

  function finish(direction: number) {
    setEditing(false);
    const current = input.current;
    if (!direction || !current || document.activeElement !== current) return;
    const cells = Array.from(current.closest("table")?.querySelectorAll<HTMLElement>("[data-assignment]") ?? []);
    const next = cells[cells.indexOf(current) + direction];
    if (next instanceof HTMLButtonElement) next.click();
    else if (next) focusInPlace(next);
    else focusCategory();
  }

  function settle() {
    setConflict(null);
    setEditing(false);
    // The dialog gives the focus back to the input, which is gone by then.
    setTimeout(focusCategory);
  }

  /** `over` is the amount to replace, when someone else changed it meanwhile. */
  function commit(direction = 0, over?: number) {
    if (committedRef.current && over === undefined) return;
    const reading = readMajorUnits(draft, { allowNegative: true, allowZero: true });
    if (!reading.ok) {
      const text = majorUnitErrorText(reading.error, currencyMinorDigits());
      setProblem(text);
      toast.add({ title: text, type: "error" });
      return;
    }
    committedRef.current = true;
    const previousAssignedCents = over ?? opened;
    const assignedCents = reading.minor;
    if (assignedCents === previousAssignedCents) return finish(direction);
    assign.mutate({ categoryId: category.categoryId, month, assignedCents, expectedAssignedCents: previousAssignedCents }, {
      onSuccess: () => {
        trackAssign({ categoryId: category.categoryId, month, previousAssignedCents,
          label: `Assigned ${fmtCents(assignedCents)} to ${category.categoryName}` });
        if (over === undefined) finish(direction);
        else settle();
      },
      onError: (error) => {
        if (error instanceof ApiError && error.details?.code === "assignment_changed") {
          const { assignedCents: now, changedBy } = error.details as { assignedCents: number; changedBy?: string | null };
          void invalidateLedger(client);
          if (now === assignedCents) return over === undefined ? finish(direction) : settle();
          return setConflict({ assignedCents: now, title: conflictTitle(changedBy ?? null, `${category.categoryName} to ${fmtCents(now)}`) });
        }
        setConflict(null);
        committedRef.current = false;
        toast.add({ title: error.message || "Could not update the plan. Try again.", type: "error" });
      },
    });
  }

  if (editing) {
    return (<>
      <Input
        ref={input}
        data-assignment
        readOnly={assign.isPending}
        aria-busy={assign.isPending}
        variant="cell" className="w-28 max-w-full scroll-my-14"
        type="text"
        inputMode="decimal"
        aria-label={`Assigned to ${category.categoryName}`}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? `assigned-problem-${category.categoryId}` : undefined}
        value={draft}
        onClick={(event) => event.stopPropagation()}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => { setProblem(""); setDraft(event.target.value); }}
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
      <AmountPreview value={draft} allowNegative allowZero className="block text-end text-xs" />
      {conflict ? (
        // A click in the dialog must not reach the row, which would open the category.
        <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
          <ConflictDialog title={conflict.title} busy={assign.isPending}
            onTheirs={settle} onMine={() => commit(0, conflict.assignedCents)}
            onClose={() => { committedRef.current = false; setConflict(null); }} />
        </span>
      ) : null}
      {problem ? <span id={`assigned-problem-${category.categoryId}`} className="sr-only">{problem}</span> : null}
    </>);
  }
  return (
    <Button
      data-assignment
      type="button"
      variant="ghost"
      size="bare"
      className="min-h-8 @max-[34rem]/plan:min-h-6"
      aria-label={`Edit assigned amount for ${category.categoryName}: ${fmtExact(category.assignedCents)}`}
      onClick={(event) => { event.stopPropagation(); committedRef.current = false; setProblem(""); setOpened(category.assignedCents); setDraft(formatMajorUnits(category.assignedCents)); setEditing(true); }}
    >
      <span data-slot="plan-amount" className={cn("font-medium @max-[34rem]/plan:text-xs @max-[34rem]/plan:text-primary @max-[34rem]/plan:underline @max-[34rem]/plan:underline-offset-2", category.assignedCents === 0 && "text-muted-foreground")}><ColumnAmount column="assigned" cents={category.assignedCents} /></span>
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
