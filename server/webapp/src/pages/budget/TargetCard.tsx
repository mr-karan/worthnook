import { useState } from "react";
import { Target } from "lucide-react";

import {
  type BudgetCategoryPlan,
  type CategoryTarget,
  type TargetBehavior,
  useAutoAssign,
  useClearTarget,
  useSetTarget,
} from "@/api/budget";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { isIsoDate } from "@/lib/dates";
import { currencySymbol, fmtCents, formatMajorUnits, parseMajorUnits } from "@/lib/money";
import { useUndo } from "@/undo/UndoProvider";
import { fundedPercent, ordinal, targetSentence, weekdayName } from "./planStatus";

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : "Could not save. Try again.");

/** The amount to assign comes from the server's Auto-Assign; the browser computes no funding figure. */
export function TargetCard({ category, month, readyToAssign }: { category: BudgetCategoryPlan; month: string; readyToAssign: number }) {
  const [editing, setEditing] = useState(false);
  const autoAssign = useAutoAssign();
  const { trackAssignBatch } = useUndo();
  const target = category.target;
  const progress = category.targetProgress;

  if (editing || target === null) {
    return editing
      ? <TargetEditor category={category} month={month} onDone={() => setEditing(false)} />
      : (
        <section className="flex flex-col gap-2 rounded-lg border border-dashed p-4" aria-label="Target">
          <p className="text-sm text-muted-foreground">No target. A target tells the plan what this category needs each month.</p>
          <Button variant="outline" className="self-start" onClick={() => setEditing(true)}>
            <Target data-icon="inline-start" aria-hidden="true" /> Create target
          </Button>
        </section>
      );
  }

  const percent = fundedPercent(category) ?? 0;
  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-4" aria-label="Target">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Target</h3>
          <p className="text-sm font-medium" data-slot="target-sentence">{targetSentence(target)}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>Edit</Button>
      </div>
      {progress !== null ? (
        <>
          <Progress value={percent} aria-label={`${percent}% of this month's target assigned`} />
          <dl className="flex flex-col gap-1.5 text-sm">
            <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Needed this month</dt><dd className="tabular-nums">{fmtCents(progress.neededCents)}</dd></div>
            <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Assigned so far</dt><dd className="tabular-nums">{fmtCents(category.assignedCents)}</dd></div>
            <div className="flex items-baseline justify-between gap-3 font-medium"><dt>To go</dt><dd className="tabular-nums">{fmtCents(progress.toGoCents)}</dd></div>
          </dl>
          {progress.expired ? <p className="text-sm text-muted-foreground">The target date has passed. Edit the target to set a new one.</p> : null}
          {progress.toGoCents > 0 && readyToAssign <= 0 ? (
            <p className="text-sm text-muted-foreground">Nothing is ready to assign. Move money from another category to meet the target.</p>
          ) : null}
          {progress.toGoCents > 0 && readyToAssign > 0 ? (
            <Button
              disabled={autoAssign.isPending}
              onClick={() => autoAssign.mutate(
                { month, strategy: "underfunded", categoryIds: [category.categoryId] },
                {
                  onSuccess: ({ changes }) => trackAssignBatch({
                    month, label: `Assigned ${fmtCents(progress.toGoCents)} to ${category.categoryName}`, assignments: changes,
                  }),
                  onError: (error) => toast.add({ title: errorMessage(error), type: "error" }),
                },
              )}
            >
              Assign {fmtCents(progress.toGoCents)} to meet the target
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

type TargetKind = CategoryTarget["kind"];
const isBehavior = (value: string | undefined): value is TargetBehavior => value === "set_aside" || value === "refill";
const REPEAT_OPTIONS = [
  { value: "", label: "Does not repeat" },
  { value: "1", label: "Every month" },
  { value: "3", label: "Every 3 months" },
  { value: "6", label: "Every 6 months" },
  { value: "12", label: "Every year" },
] as const;

function TargetEditor({ category, month, onDone }: { category: BudgetCategoryPlan; month: string; onDone: () => void }) {
  const initial = category.target;
  const [kind, setKind] = useState<TargetKind>(initial?.kind ?? "monthly");
  const [amount, setAmount] = useState(initial ? formatMajorUnits(initial.amountCents) : "");
  const [behavior, setBehavior] = useState<TargetBehavior>(initial && initial.kind !== "by_date" ? initial.behavior : "set_aside");
  const [dueDay, setDueDay] = useState(initial?.kind === "monthly" && initial.dueDay !== null ? String(initial.dueDay) : "");
  const [weekday, setWeekday] = useState(initial?.kind === "weekly" ? String(initial.weekday) : "1");
  const [dueDate, setDueDate] = useState(initial?.kind === "by_date" ? initial.dueDate : "");
  const [repeat, setRepeat] = useState(initial?.kind === "by_date" && initial.repeatMonths !== null ? String(initial.repeatMonths) : "");
  const setTarget = useSetTarget();
  const clearTarget = useClearTarget();

  const build = (): CategoryTarget | string => {
    const amountCents = parseMajorUnits(amount);
    if (amountCents === null) return "Enter an amount greater than zero.";
    switch (kind) {
      case "monthly":
        return { kind, behavior, amountCents, dueDay: dueDay === "" ? null : Number(dueDay) };
      case "weekly":
        return { kind, behavior, amountCents, weekday: Number(weekday) };
      case "by_date":
        if (!isIsoDate(dueDate)) return "Choose the date the money is needed by.";
        return { kind, amountCents, dueDate, repeatMonths: repeat === "" ? null : Number(repeat) };
    }
  };

  const save = () => {
    const target = build();
    if (typeof target === "string") {
      toast.add({ title: target, type: "error" });
      return;
    }
    setTarget.mutate({ month, categoryId: category.categoryId, target }, {
      onSuccess: onDone,
      onError: (error) => toast.add({ title: errorMessage(error), type: "error" }),
    });
  };
  const remove = () => clearTarget.mutate({ month, categoryId: category.categoryId }, {
    onSuccess: onDone,
    onError: (error) => toast.add({ title: errorMessage(error), type: "error" }),
  });

  return (
    <section className="flex flex-col gap-4 rounded-lg border bg-card p-4" aria-label="Edit target">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{initial ? "Edit target" : "New target"}</h3>
      <Tabs value={kind} onValueChange={(value: TargetKind) => setKind(value)}>
        <TabsList className="w-full">
          <TabsTrigger value="monthly">Monthly</TabsTrigger>
          <TabsTrigger value="weekly">Weekly</TabsTrigger>
          <TabsTrigger value="by_date">By date</TabsTrigger>
        </TabsList>
      </Tabs>
      <FieldGroup>
        {kind !== "by_date" ? (
          <Field>
            <FieldLabel id="target-behavior-label">Each {kind === "monthly" ? "month" : "week"}</FieldLabel>
            <ToggleGroup
              variant="outline"
              spacing={0}
              aria-labelledby="target-behavior-label"
              value={[behavior]}
              onValueChange={(values: string[]) => { const next = values[0]; if (isBehavior(next)) setBehavior(next); }}
            >
              <ToggleGroupItem value="set_aside">Set aside</ToggleGroupItem>
              <ToggleGroupItem value="refill">Refill up to</ToggleGroupItem>
            </ToggleGroup>
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor="target-amount">{kind === "by_date" ? "Amount to have" : "Amount"} ({currencySymbol()})</FieldLabel>
          <Input id="target-amount" inputMode="decimal" className="tabular-nums" value={amount} onChange={(event) => setAmount(event.target.value)} />
        </Field>
        {kind === "monthly" ? (
          <Field>
            <FieldLabel htmlFor="target-due-day">By</FieldLabel>
            <NativeSelect id="target-due-day" className="w-full" value={dueDay} onChange={(event) => setDueDay(event.target.value)}>
              <NativeSelectOption value="">End of the month</NativeSelectOption>
              {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
                <NativeSelectOption key={day} value={String(day)}>The {ordinal(day)}</NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        {kind === "weekly" ? (
          <Field>
            <FieldLabel htmlFor="target-weekday">Every</FieldLabel>
            <NativeSelect id="target-weekday" className="w-full" value={weekday} onChange={(event) => setWeekday(event.target.value)}>
              {Array.from({ length: 7 }, (_, day) => (
                <NativeSelectOption key={day} value={String(day)}>{weekdayName(day)}</NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        {kind === "by_date" ? (
          <>
            <Field>
              <FieldLabel htmlFor="target-due-date">By</FieldLabel>
              <Input id="target-due-date" type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="target-repeat">Repeat</FieldLabel>
              <NativeSelect id="target-repeat" className="w-full" value={repeat} onChange={(event) => setRepeat(event.target.value)}>
                {REPEAT_OPTIONS.map((option) => <NativeSelectOption key={option.value} value={option.value}>{option.label}</NativeSelectOption>)}
              </NativeSelect>
            </Field>
          </>
        ) : null}
      </FieldGroup>
      <div className="flex items-center gap-2">
        {initial ? <Button variant="ghost" className="text-destructive" disabled={clearTarget.isPending} onClick={remove}>Remove</Button> : null}
        <Button variant="outline" className="ml-auto" onClick={onDone}>Cancel</Button>
        <Button disabled={setTarget.isPending} onClick={save}>Save target</Button>
      </div>
    </section>
  );
}
