import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Goal as GoalIcon, MoveRight } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { useHouseholdToday } from "@/api/householdToday";
import { type Goal, type GoalStatus, useGoals, useSweep, useSweepPreview } from "@/api/goals";
import { CategoryMark } from "@/components/CategoryMark";
import { Figure } from "@/components/Figure";
import { PageHeader } from "@/components/PageHeader";
import { EmptyState, ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast";
import { useSignedIn } from "@/hooks/useSession";
import { isMonthKey, monthTitle, shiftMonth } from "@/lib/dates";
import { fmtCents } from "@/lib/money";
import { cn } from "@/lib/utils";
import { useUndo } from "@/undo/UndoProvider";

const STATUS_LABEL: Record<GoalStatus, string> = {
  reached: "Reached",
  on_track: "On track",
  behind: "Needs money",
  overdue: "Date passed",
};

// A goal that needs money is a warning, never the overspent colour.
const STATUS_TONE: Record<GoalStatus, string> = {
  reached: "text-money-in",
  on_track: "text-money-in",
  behind: "text-warning",
  overdue: "text-warning",
};

// Goals run past this year, so the year is always shown.
function dueText(ymd: string): string {
  return new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function GoalsPage() {
  const connected = useSignedIn();
  const [searchParams, setSearchParams] = useSearchParams();
  const todayQ = useHouseholdToday(connected);
  const rawMonth = searchParams.get("month");
  const month = isMonthKey(rawMonth) ? rawMonth : (todayQ.month ?? "");
  const goalsQ = useGoals(month, connected && Boolean(month));
  const [sweeping, setSweeping] = useState(false);
  const navigate = useNavigate();
  const anchor = useMemo(() => {
    const [year, monthNumber] = month.split("-").map(Number);
    return new Date(year || 2000, (monthNumber || 1) - 1, 1);
  }, [month]);

  const goShift = (delta: number) => {
    const next = new URLSearchParams(searchParams);
    next.set("month", shiftMonth(month, delta));
    setSearchParams(next);
  };

  const goals = goalsQ.data?.goals ?? [];
  const header = <PageHeader workflow="plan" title="Plan" />;
  if (todayQ.isError && !isMonthKey(rawMonth)) return <>{header}<ErrorState message={todayQ.error?.message} onRetry={() => void todayQ.refetch()} /></>;
  if (goalsQ.isError) return <>{header}<ErrorState message={goalsQ.error.message} onRetry={() => void goalsQ.refetch()} /></>;
  if (!month || goalsQ.isLoading || !goalsQ.data) return <>{header}<Skeleton className="h-96 w-full" /></>;

  return (
    <>
      {header}
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => goShift(-1)}>
              <ChevronLeft aria-hidden="true" />
            </Button>
            <h2 className="font-heading text-lg font-semibold leading-tight">{monthTitle(anchor)}</h2>
            <Button variant="ghost" size="icon-sm" aria-label="Next month" onClick={() => goShift(1)}>
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
          {goals.length > 0 ? (
            <Button size="sm" onClick={() => setSweeping(true)}>
              <MoveRight data-icon="inline-start" aria-hidden="true" /> Sweep leftovers
            </Button>
          ) : null}
        </div>
        {goals.length === 0 ? (
          <EmptyState
            icon={GoalIcon}
            title="No goals."
            hint="A goal is a category with a target date. Set one on the Plan page."
            action={{ label: "Open Plan", onClick: () => void navigate(`/budget?month=${month}`) }}
          />
        ) : (
          <ul className="flex flex-col divide-y border-y" aria-label={`Goals for ${monthTitle(anchor)}`}>
            {goals.map((goal) => <GoalRow key={goal.categoryId} goal={goal} month={month} />)}
          </ul>
        )}
      </div>
      {sweeping ? <SweepDialog month={month} monthLabel={monthTitle(anchor)} goals={goals} onClose={() => setSweeping(false)} /> : null}
    </>
  );
}

function GoalRow({ goal, month }: { goal: Goal; month: string }) {
  const percent = goal.goalCents === 0 ? 100 : Math.round((Math.max(0, goal.savedCents) / goal.goalCents) * 100);
  return (
    <li className="flex flex-col gap-2 py-4" aria-label={goal.categoryName} data-slot="goal-row">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 items-center gap-2.5">
          <CategoryMark name={goal.categoryName} />
          <div className="flex min-w-0 flex-col">
            <Link to={`/budget?month=${month}&category=${encodeURIComponent(goal.categoryId)}`} className="truncate font-medium hover:underline">
              {goal.categoryName}
            </Link>
            <span className="text-xs text-muted-foreground">Due {dueText(goal.dueDate)}</span>
          </div>
        </div>
        <div className="flex items-baseline gap-2 tabular-nums">
          <Figure cents={goal.savedCents} className="text-xl font-semibold" />
          <span className="text-sm text-muted-foreground">of {fmtCents(goal.goalCents)}</span>
        </div>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, percent)}
        aria-label={`${goal.categoryName} ${percent}% saved`}
      >
        <div className={cn("h-full rounded-full", goal.status === "reached" ? "bg-money-in" : "bg-primary")} style={{ width: `${Math.min(100, percent)}%` }} />
      </div>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-xs">
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-muted-foreground">
          <div className="flex gap-1"><dt>Saved</dt><dd className="tabular-nums">{percent}%</dd></div>
          <div className="flex gap-1"><dt>Left to save</dt><dd className="tabular-nums">{fmtCents(goal.remainingCents)}</dd></div>
          <div className="flex gap-1"><dt>Needed this month</dt><dd className="tabular-nums">{fmtCents(goal.neededCents)}</dd></div>
          <div className="flex gap-1"><dt>Assigned this month</dt><dd className="tabular-nums">{fmtCents(goal.assignedCents)}</dd></div>
        </dl>
        <p className={cn("ml-auto font-medium", STATUS_TONE[goal.status])} data-slot="goal-status">
          {goal.status === "behind" ? `${fmtCents(goal.toGoCents)} more needed` : STATUS_LABEL[goal.status]}
        </p>
      </div>
    </li>
  );
}

function SweepDialog({ month, monthLabel, goals, onClose }: { month: string; monthLabel: string; goals: Goal[]; onClose: () => void }) {
  const [toCategoryId, setToCategoryId] = useState(() =>
    (goals.find((g) => g.status === "behind") ?? goals.find((g) => g.status !== "reached") ?? goals[0])?.categoryId ?? "");
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const preview = useSweepPreview(month, toCategoryId);
  const sweep = useSweep();
  const { trackAssignBatch } = useUndo();
  const goalName = goals.find((g) => g.categoryId === toCategoryId)?.categoryName ?? "";
  const moves = preview.data?.moves ?? [];
  const chosen = moves.filter((m) => !skipped.has(m.categoryId));
  const chosenCents = chosen.reduce((sum, m) => sum + m.amountCents, 0);

  const toggle = (categoryId: string, checked: boolean) => setSkipped((prev) => {
    const next = new Set(prev);
    if (checked) next.delete(categoryId);
    else next.add(categoryId);
    return next;
  });

  const submit = () => sweep.mutate({ month, toCategoryId, categoryIds: chosen.map((m) => m.categoryId) }, {
    onSuccess: ({ changes, moves: moved }) => {
      const total = moved.reduce((sum, m) => sum + m.amountCents, 0);
      if (changes.length > 0) trackAssignBatch({ month, label: `Moved ${fmtCents(total)} to ${goalName}`, assignments: changes });
      else toast.add({ title: "Nothing changed." });
      onClose();
    },
    onError: (error) => toast.add({ title: error instanceof Error ? error.message : "Could not move money. Try again.", type: "error" }),
  });

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !sweep.isPending) onClose(); }}>
      <DialogContent className="flex max-h-9/10 flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="shrink-0 px-6 pt-6 pb-4 pr-12">
          <DialogTitle>Sweep leftovers</DialogTitle>
          <DialogDescription>Move what is left in each category in {monthLabel} to a goal.</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-6 pb-6">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Goal
            <NativeSelect value={toCategoryId} onChange={(event) => { setToCategoryId(event.target.value); setSkipped(new Set()); }}>
              {goals.map((g) => <NativeSelectOption key={g.categoryId} value={g.categoryId}>{g.categoryName}</NativeSelectOption>)}
            </NativeSelect>
          </label>
          {preview.isError ? (
            <ErrorState title="Could not load the moves." message={preview.error.message} onRetry={() => void preview.refetch()} />
          ) : preview.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : moves.length === 0 ? (
            <p className="text-sm text-muted-foreground">No category has money left over.</p>
          ) : (
            <ul className="flex flex-col divide-y border-y" aria-label="Moves">
              {moves.map((move) => (
                <li key={move.categoryId}>
                  <label className="flex items-center gap-3 py-2 text-sm">
                    <Checkbox
                      checked={!skipped.has(move.categoryId)}
                      onCheckedChange={(checked) => toggle(move.categoryId, checked)}
                      aria-label={`Move ${move.categoryName}`}
                    />
                    <span className="flex-1 truncate">{move.categoryName}</span>
                    <span className="tabular-nums">{fmtCents(move.amountCents)}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">Card payment money and other goals stay where they are. Ready to Assign does not change.</p>
        </div>
        <DialogFooter className="shrink-0 flex-row justify-end border-t px-6 py-3">
          <Button type="button" variant="ghost" disabled={sweep.isPending} onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={sweep.isPending || chosen.length === 0} onClick={submit}>
            {sweep.isPending ? "Moving…" : `Move ${fmtCents(chosenCents)}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
