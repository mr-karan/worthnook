import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, Plus, Target } from "lucide-react";

import { type BudgetCategoryPlan, useSetTarget } from "@/api/budget";
import { useBootstrap } from "@/api/ledger";
import { type Goal, useReport } from "@/api/reports";
import { AmountPreview } from "@/components/AmountPreview";
import { CategoryMark } from "@/components/CategoryMark";
import { Figure } from "@/components/Figure";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { currencyMinorDigits, currencySymbol, fmtCents, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import { payoffTitle, TargetEditor } from "./budget/TargetCard";
import { activityEvidenceUrl } from "./overview/evidence";
import { categoryLabels } from "./budget/planUtils";
import { formatPeriodDate, formatPeriodRange } from "./overview/periodDates";

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-4";

export function GoalsPage() {
  const boot = useBootstrap();
  const goals = useReport("goals");
  const investingGroups = new Set(boot.data?.categoryGroups.filter(group => group.isInvesting).map(group => group.id));
  const investingCategories = new Set(boot.data?.categories.filter(c => investingGroups.has(c.groupId)).map(c => c.id));
  const setTarget = useSetTarget();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<BudgetCategoryPlan>();
  const labels = categoryLabels(boot.data?.budget.groups ?? []);
  const owed = new Map(Object.entries(boot.data?.cardCategories ?? {}).map(([categoryId, accountId]) =>
    [categoryId, Math.max(0, -(boot.data!.accounts.find(a => a.id === accountId)?.balanceCents ?? 0))]));
  const choices = boot.data?.budget.groups.flatMap(g => g.categories).filter(c => !c.target && !c.hidden && (!c.isCreditCardPayment || owed.get(c.categoryId))) ?? [];
  const saving = goals.data?.filter(goal => goal.owedCents === undefined) ?? [];
  const debts = goals.data?.filter(goal => goal.owedCents !== undefined) ?? [];
  if (selected && !choices.some(c => c.categoryId === selected.categoryId)) choices.push(selected);
  return <>
    <PageHeader title="Goals" actions={<Button size="sm" onClick={() => { setSelected(undefined); setCreating(true); }} disabled={!boot.data}>
      <Plus aria-hidden="true" /> New goal
    </Button>} />
    {goals.isLoadingError || boot.isLoadingError ? <ErrorState title="Could not load goals." message={(goals.error ?? boot.error)!.message}
      onRetry={() => { void goals.refetch(); void boot.refetch(); }} /> : !goals.data ? <Skeleton className="h-64" /> :
      goals.data.length === 0 ? <EmptyState title="What are you saving for?" icon={Target}
        hint="Choose a category, an amount and a date. Your goal will also appear in Plan." /> :
        <>
          {saving.length > 0 && <div className={GRID}>
            {saving.map(goal => <GoalCard key={goal.categoryId} goal={goal} investing={investingCategories.has(goal.categoryId)} />)}
          </div>}
          {debts.length > 0 && <section className="grid gap-3" aria-labelledby="debts">
            <h2 id="debts" className="sheet-title">Paying off debt</h2>
            <div className={GRID}>{debts.map(goal => <GoalCard key={goal.categoryId} goal={goal} investing={false} />)}</div>
          </section>}
        </>}
    <Link to="/reports?view=forecast" className={buttonVariants({ variant: "outline", className: "self-start" })}>
      Compare future balances <ArrowRight aria-hidden="true" />
    </Link>
    <Dialog open={creating} onOpenChange={open => { if (!setTarget.isPending) setCreating(open); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto overscroll-contain">
        <DialogHeader><DialogTitle>New goal</DialogTitle></DialogHeader>
        {choices.length > 0 && <NativeSelect disabled={setTarget.isPending} aria-label="Category without a target" value={selected?.categoryId ?? ""} onChange={e => setSelected(choices.find(c => c.categoryId === e.target.value))}>
          <NativeSelectOption value="">Choose a category without a target</NativeSelectOption>
          {choices.map(c => <NativeSelectOption key={c.categoryId} value={c.categoryId}>{c.isCreditCardPayment ? payoffTitle(c, owed.get(c.categoryId)) : labels.get(c.categoryId) ?? c.categoryName}</NativeSelectOption>)}
        </NativeSelect>}
        {selected && boot.data && <TargetEditor setTarget={setTarget} key={selected.categoryId} category={selected} month={boot.data.month} owedCents={owed.get(selected.categoryId)} goal onDone={() => setCreating(false)} />}
        <Link className="focus-ring text-sm font-semibold text-primary hover:underline active:opacity-75" to="/budget">Add a category or change a target in Plan →</Link>
      </DialogContent>
    </Dialog>
  </>;
}

function contribution(cents: number) {
  return formatMajorUnits(cents).replace(/\.0+$/, "");
}

function GoalCard({ goal, investing }: { goal: Goal; investing: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const text = draft ?? contribution(goal.monthlyCents);
  const reading = readMajorUnits(text, { allowZero: true });
  const monthly = reading.ok ? reading.minor : goal.monthlyCents;
  useEffect(() => {
    if (!reading.ok) return;
    const timer = setTimeout(() => setPreview(monthly === goal.monthlyCents ? null : monthly), 250);
    return () => clearTimeout(timer);
  }, [monthly, goal.monthlyCents, reading.ok]);
  const trial = useReport("goals", { categoryId: goal.categoryId, monthlyCents: String(preview ?? 0) }, preview !== null);
  const projection = preview === null ? goal : trial.data?.[0];
  const required = goal.requiredCents;
  const debt = goal.owedCents !== undefined;
  // What came out of a card's envelope paid the card, so it is not spending.
  const history = debt ? goal.history.filter(row => row.assignedCents) : goal.history;
  const percent = goal.targetCents ? Math.min(100, Math.floor(goal.coveredCents / goal.targetCents * 100)) : 100;
  return <section className="row-span-4 grid min-w-0 grid-rows-subgrid gap-4 surface p-sheet" aria-label={goal.name}>
    <div className="flex items-center gap-3">
      <CategoryMark name={goal.name} className="size-11 shrink-0 rounded-xl bg-money-in-soft p-2.5 text-money-in" />
      <div className="min-w-0">
        <h2 className="sheet-title wrap-anywhere">{goal.name}</h2>
        <p className="text-sm text-muted-foreground">{goal.dueDate === null ? `${fmtCents(goal.monthlyCents)} every month` : `${debt ? "Pay off by" : "By"} ${formatPeriodDate(goal.dueDate)}`}{!debt && goal.countedCents === null && " · Replenish after spending"}</p>
      </div>
      <Link to={"/budget?category=" + encodeURIComponent(goal.categoryId)} className={buttonVariants({ variant: "outline", size: "sm", className: "ms-auto" })}>Plan <ArrowRight aria-hidden="true" /></Link>
    </div>
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <strong className="text-2xl"><Figure cents={goal.coveredCents} /></strong>
        <span className="text-sm tabular-nums">{debt ? `set aside of ${fmtCents(goal.targetCents)} owed` : `${percent}% of ${fmtCents(goal.targetCents)}`}</span>
      </div>
      <progress className="funding-progress" max={goal.targetCents || 1} value={goal.targetCents ? Math.min(goal.coveredCents, goal.targetCents) : 1} aria-label={goal.name + " funded"} />
      {goal.countedCents ? <p className="text-sm text-muted-foreground">{fmtCents(goal.availableCents)} available · {fmtCents(goal.countedCents)} already spent</p>
        : null}
    </div>
    {goal.gapCents > 0 ? <div className="grid content-start gap-2 rounded-xl bg-muted/60 p-4 text-sm">
      <label className="grid gap-2 font-medium">Try a monthly contribution ({currencySymbol()})
        <Input inputMode="decimal" aria-label={"Monthly contribution for " + goal.name} value={text}
          aria-invalid={!reading.ok} onChange={e => setDraft(e.target.value)} />
        <AmountPreview value={text} allowZero />
      </label>
      {!reading.ok ? <p role="alert">{majorUnitErrorText(reading.error, currencyMinorDigits())}</p>
        : <p className="font-semibold" aria-live="polite">
          {monthly !== (preview ?? goal.monthlyCents) || !projection
            ? trial.isError ? "Could not calculate this date." : "Calculating…"
            : projection.completion ? (debt ? "Paid off by " : "Funded by ") + formatPeriodDate(projection.completion)
            : monthly ? "More than 100 years away" : "No further contributions"}
        </p>}
      {debt && <p>New interest, or purchases without money set aside, move this date.</p>}
      {goal.dueDate === null ? null : required === null ? <p>The due date has passed. Set a new date in Plan.</p>
        : monthly !== required && <button type="button" className="focus-ring w-fit rounded-sm text-start font-semibold text-primary hover:underline active:opacity-75"
          onClick={() => setDraft(contribution(required))}>
          Try {fmtCents(required)} a month from {formatPeriodDate(goal.starts)} to finish on time
        </button>}
    </div> : <p className="font-semibold text-money-in">{!debt ? "Fully funded" : goal.targetCents ? "Enough is set aside to pay it off" : "Nothing is owed"}</p>}
    <details className="text-sm">
      <summary className="focus-ring cursor-pointer rounded-sm font-semibold hover:underline active:opacity-75">Last 12 months</summary>
      {!history.length && <p className="pbs-2 text-muted-foreground">{debt ? "No money set aside" : "No contributions or purchases"} in this period.</p>}
      {history.map(row => <div key={row.month} className="flex flex-wrap justify-between gap-1 border-be py-3 text-sm tabular-nums">
        <span>{formatPeriodRange(row.startDate, row.endDate)}</span>
        <span>
          <Link className="focus-ring inline-flex items-center hover:underline active:opacity-75" to={"/budget?month=" + row.month + "&category=" + encodeURIComponent(goal.categoryId)}>
            {fmtCents(row.assignedCents)} assigned
          </Link>
          {!debt && row.spendingCents !== 0 && <> · <Link className="focus-ring inline-flex items-center hover:underline active:opacity-75" to={activityEvidenceUrl(row, investing ? "investing" : "spending", goal.categoryId)}>
            {fmtCents(row.spendingCents)} {investing ? "invested" : "spent"}
          </Link></>}
        </span>
      </div>)}
    </details>
  </section>;
}
