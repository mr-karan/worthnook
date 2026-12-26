import { useState } from "react";
import { Link } from "react-router";
import { ArrowRight, Plus, Target } from "lucide-react";

import { type BudgetCategoryPlan, useSetTarget } from "@/api/budget";
import { useBootstrap } from "@/api/ledger";
import { type Goal, useReport } from "@/api/reports";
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
import { TargetEditor } from "./budget/TargetCard";
import { activityEvidenceUrl } from "./overview/evidence";
import { formatPeriodDate, formatPeriodRange } from "./overview/periodDates";

export function GoalsPage() {
  const boot = useBootstrap();
  const goals = useReport("goals");
  const setTarget = useSetTarget();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<BudgetCategoryPlan>();
  const choices = boot.data?.budget.groups.flatMap(g => g.categories).filter(c => !c.isCreditCardPayment && !c.target) ?? [];
  if (selected && !choices.some(c => c.categoryId === selected.categoryId)) choices.push(selected);
  return <>
    <PageHeader title="Goals" actions={<Button size="sm" onClick={() => { setSelected(undefined); setCreating(true); }} disabled={!boot.data}>
      <Plus aria-hidden="true" /> New goal
    </Button>} />
    {goals.isLoadingError || boot.isLoadingError ? <ErrorState title="Could not load goals." message={(goals.error ?? boot.error)!.message}
      onRetry={() => { void goals.refetch(); void boot.refetch(); }} /> : !goals.data ? <Skeleton className="h-64" /> :
      goals.data.length === 0 ? <EmptyState title="What are you saving for?" icon={Target}
        hint="Choose a category, an amount and a date. Your goal will also appear in Plan." /> :
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-4">
          {goals.data.map(goal => <GoalCard key={goal.categoryId} goal={goal} />)}
        </div>}
    <Link to="/reports?view=forecast" className={buttonVariants({ variant: "outline", className: "self-start" })}>
      Compare future balances <ArrowRight aria-hidden="true" />
    </Link>
    <Dialog open={creating} onOpenChange={open => { if (!setTarget.isPending) setCreating(open); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>New goal</DialogTitle></DialogHeader>
        {choices.length > 0 && <NativeSelect disabled={setTarget.isPending} aria-label="Category without a target" value={selected?.categoryId ?? ""} className="w-full" onChange={e => setSelected(choices.find(c => c.categoryId === e.target.value))}>
          <NativeSelectOption value="">Choose a category without a target</NativeSelectOption>
          {choices.map(c => <NativeSelectOption key={c.categoryId} value={c.categoryId}>{c.categoryName}</NativeSelectOption>)}
        </NativeSelect>}
        {selected && boot.data && <TargetEditor setTarget={setTarget} key={selected.categoryId} category={selected} month={boot.data.month} goal onDone={() => setCreating(false)} />}
        <Link className="focus-ring text-sm font-semibold text-primary hover:underline active:opacity-75" to="/budget">Add a category or change a target in Plan →</Link>
      </DialogContent>
    </Dialog>
  </>;
}

function GoalCard({ goal }: { goal: Goal }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const text = draft ?? formatMajorUnits(goal.monthlyCents);
  const reading = readMajorUnits(text, { allowZero: true });
  const monthly = reading.ok ? reading.minor : goal.monthlyCents;
  const commit = (cents: number) => {
    setDraft(formatMajorUnits(cents));
    setPreview(cents === goal.monthlyCents ? null : cents);
  };
  const trial = useReport("goals", { categoryId: goal.categoryId, monthlyCents: String(preview ?? 0) }, preview !== null);
  const projection = preview === null ? goal : trial.data?.[0];
  const percent = Math.min(100, Math.floor(goal.coveredCents / goal.targetCents * 100));
  return <section className="grid min-w-0 gap-4 rounded-2xl border bg-card p-[clamp(1rem,2cqi,1.5rem)]" aria-label={goal.name}>
    <div className="flex items-center gap-3">
      <CategoryMark name={goal.name} className="size-11 shrink-0 rounded-xl bg-money-in-soft p-2.5 text-money-in" />
      <div className="min-w-0">
        <h2 className="sheet-title wrap-anywhere">{goal.name}</h2>
        <p className="text-sm text-muted-foreground">By {formatPeriodDate(goal.dueDate)}</p>
      </div>
      <Link to={"/budget?category=" + encodeURIComponent(goal.categoryId)} className={buttonVariants({ variant: "outline", size: "sm", className: "ms-auto" })}>Plan <ArrowRight aria-hidden="true" /></Link>
    </div>
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <strong className="text-2xl"><Figure cents={goal.coveredCents} /></strong>
        <span className="text-sm tabular-nums">{percent}% of {fmtCents(goal.targetCents)}</span>
      </div>
      <progress className="funding-progress" max={goal.targetCents} value={Math.min(goal.coveredCents, goal.targetCents)} aria-label={goal.name + " funded"} />
      <p className="text-sm text-muted-foreground">{fmtCents(goal.availableCents)} available
        {goal.countedCents !== null ? " · " + fmtCents(goal.countedCents) + " already spent" : " · Replenish after spending"}</p>
    </div>
    {goal.gapCents > 0 ? <div className="grid gap-2 rounded-xl bg-muted/60 p-4 text-sm">
      <label className="flex flex-wrap justify-between gap-1 font-semibold">
        Try a monthly contribution <span className="tabular-nums">{fmtCents(monthly)}</span>
        <input type="range" className="focus-ring min-h-8 w-full cursor-pointer accent-primary active:opacity-80"
          min={0} max={Math.max(goal.monthlyCents, goal.gapCents, monthly)} value={monthly} aria-label={"Monthly contribution for " + goal.name}
          aria-valuetext={fmtCents(monthly)} onChange={e => setDraft(formatMajorUnits(Number(e.target.value)))}
          onPointerUp={e => commit(Number(e.currentTarget.value))}
          onKeyUp={e => commit(Number(e.currentTarget.value))}
          onBlur={e => commit(Number(e.currentTarget.value))} />
      </label>
      <label className="grid gap-1">Exact contribution for {goal.name} ({currencySymbol()})
        <Input inputMode="decimal" value={text} aria-invalid={!reading.ok}
          onChange={e => setDraft(e.target.value)}
          onBlur={() => { if (reading.ok) commit(monthly); }}
          onKeyDown={e => { if (e.key === "Enter" && reading.ok) commit(monthly); }} />
      </label>
      {!reading.ok && <p role="alert">{majorUnitErrorText(reading.error, currencyMinorDigits())}</p>}
      <p className="font-semibold" aria-live="polite">{!reading.ok || monthly !== (preview ?? goal.monthlyCents) ? "Preview pending" : !projection ? trial.isError ? "Could not calculate this date." : "Calculating…" :
        projection.completion ? "Funded by " + formatPeriodDate(projection.completion) : monthly ? "More than 100 years away" : "No further contributions"}</p>
      <p>{goal.requiredCents === null ? "The due date has passed. Set a new date in Plan." :
        "To finish on time, add " + fmtCents(goal.requiredCents) + " a month from " + formatPeriodDate(goal.starts) + "."}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Preview only. Assumes no other changes.</span>
        {goal.requiredCents !== null && <button type="button" className="focus-ring rounded-sm font-semibold text-primary hover:underline active:opacity-75"
          onClick={() => commit(goal.requiredCents!)}>Try that amount</button>}
      </div>
    </div> : <p className="font-semibold text-money-in">Fully funded</p>}
    <details className="text-sm">
      <summary className="focus-ring cursor-pointer rounded-sm font-semibold hover:underline active:opacity-75">Last 12 months</summary>
      {!goal.history.length && <p className="pbs-2 text-muted-foreground">No contributions or purchases in this period.</p>}
      {goal.history.map(row => <div key={row.month} className="flex flex-wrap justify-between gap-1 border-be py-3 text-sm tabular-nums">
        <span>{formatPeriodRange(row.startDate, row.endDate)}</span>
        <span>
          <Link className="focus-ring hover:underline active:opacity-75" to={"/budget?month=" + row.month + "&category=" + encodeURIComponent(goal.categoryId)}>
            {fmtCents(row.assignedCents)} assigned
          </Link>
          {row.spendingCents !== 0 && <> · <Link className="focus-ring hover:underline active:opacity-75" to={activityEvidenceUrl(row, "spending", goal.categoryId)}>
            {fmtCents(row.spendingCents)} spent
          </Link></>}
        </span>
      </div>)}
    </details>
  </section>;
}
