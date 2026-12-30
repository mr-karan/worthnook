import { useState } from "react";
import { Target } from "lucide-react";

import {
  type BudgetCategoryPlan,
  type CategoryTarget,
  type TargetBehavior,
  useAutoAssign,
  useAutoAssignPreview,
  useClearTarget,
  useSetTarget,
} from "@/api/budget";
import { AmountPreview } from "@/components/AmountPreview";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/DateField";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { toast } from "@/components/ui/toast";
import { isIsoDate, monthTitle, shiftMonth } from "@/lib/dates";
import { currencyMinorDigits, currencySymbol, fmtCents, fmtExact, formatMajorUnits, majorUnitErrorText, moneyColumn, readMajorUnits } from "@/lib/money";
import { useUndo } from "@/undo/UndoProvider";
import { fundedPercent, ordinal, targetSentence, weekdayName } from "./planStatus";

const titleOf = (month: string) => monthTitle(new Date(`${month}-01T12:00:00`));
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : "Could not save. Try again.");

/** What the target of a credit card is about, with the debt when the page knows it. */
export const payoffTitle = (category: BudgetCategoryPlan, owedCents: number | undefined) =>
  `Pay off ${category.categoryName} balance${owedCents ? ` (${fmtCents(owedCents)})` : ""}`;

/** The amount to assign comes from the server's Auto-Assign; the browser computes no funding figure. */
export function TargetCard({ category, month, readyToAssign, owedCents }: {
  category: BudgetCategoryPlan;
  month: string;
  readyToAssign: number;
  /** On a credit card, what is owed today. Undefined in other months. */
  owedCents?: number;
}) {
  const [editing, setEditing] = useState(false);
  const autoAssign = useAutoAssign();
  const setTarget = useSetTarget();
  const { trackPlan } = useUndo();
  const target = category.target;
  const card = category.isCreditCardPayment;
  const progress = category.targetProgress;
  const canFund = !editing && (progress?.toGoCents ?? 0) > 0 && readyToAssign > 0;
  const preview = useAutoAssignPreview(month, category.categoryId, canFund);
  const amount = preview.data?.strategies.find(item => item.strategy === "underfunded")?.deltaCents;

  // A target needs a debt to pay off.
  if (card && !editing && target === null && !owedCents) return null;
  if (editing || target === null) {
    return editing
      ? <TargetEditor setTarget={setTarget} category={category} month={month} owedCents={owedCents} onDone={() => setEditing(false)} />
      : card ? (
        <Button variant="outline" className="h-auto self-start whitespace-normal" onClick={() => setEditing(true)}>
          <Target data-icon="inline-start" aria-hidden="true" /> {payoffTitle(category, owedCents)}
        </Button>
      ) : (
        <section className="flex flex-col gap-2 rounded-lg border border-dashed p-4" aria-label="Target">
          <p className="text-sm text-muted-foreground">No target. A target tells the plan what this category needs each month.</p>
          <Button variant="outline" className="self-start" onClick={() => setEditing(true)}>
            <Target data-icon="inline-start" aria-hidden="true" /> Create target
          </Button>
        </section>
      );
  }

  const format = moneyColumn([category.assignedCents, progress?.neededCents ?? 0, progress?.toGoCents ?? 0]);
  const percent = fundedPercent(category) ?? 0;
  const later = category.laterTargets ?? [];
  const changes = [
    ...(progress === null && target.startMonth ? [`Starts in ${titleOf(target.startMonth)}.`] : []),
    ...(target.endMonth && later[0]?.startMonth !== shiftMonth(target.endMonth, 1) ? [`Ends after ${titleOf(target.endMonth)}.`] : []),
    ...later.map(next => `From ${titleOf(next.startMonth!)}: ${targetSentence(next, card)}`),
  ];
  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-4" aria-label="Target">
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground caps">Target</h3>
          <p className="text-sm font-medium" data-slot="target-sentence">{targetSentence(target, card)}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>Edit</Button>
      </div>
      {card && owedCents === 0 ? <p className="text-sm text-muted-foreground">Nothing is owed on this card.</p> : progress !== null ? (
        <>
          <Progress value={percent} aria-label={`${percent}% of this month's target assigned`} />
          <dl className="flex flex-col gap-1.5 text-sm">
            <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Needed this month</dt><dd className="tabular-nums">{format(progress.neededCents)}</dd></div>
            <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">Assigned so far</dt><dd className="tabular-nums">{format(category.assignedCents)}</dd></div>
            <div className="flex items-baseline justify-between gap-3 font-medium"><dt>To go</dt><dd className="tabular-nums">{format(progress.toGoCents)}</dd></div>
          </dl>
          {progress.expired ? <p className="text-sm text-muted-foreground">The target date has passed. Edit the target to set a new one.</p> : null}
          {progress.toGoCents > 0 && readyToAssign <= 0 ? (
            <p className="text-sm text-muted-foreground">Nothing is ready to assign. Move money from another category to meet the target.</p>
          ) : null}
          {canFund && preview.isError ? (
            <Button variant="outline" onClick={() => void preview.refetch()}>Retry funding estimate</Button>
          ) : canFund ? (
            <Button
              disabled={autoAssign.isPending || !amount || amount < 0}
              onClick={() => autoAssign.mutate(
                { month, strategy: "underfunded", categoryIds: [category.categoryId] },
                {
                  onSuccess: ({ changes, undo }) => {
                    const change = changes.find(item => item.categoryId === category.categoryId);
                    if (!change || !undo) return toast.add({ title: "Nothing changed." });
                    const delta = change.assignedCents - change.previousAssignedCents;
                    trackPlan({ undo, label: `Assigned ${fmtCents(delta)} to ${category.categoryName}` });
                  },
                  onError: (error) => toast.add({ title: errorMessage(error), type: "error" }),
                },
              )}
            >
              {preview.isPending ? "Checking available money…" : amount && amount > 0 ? `Assign ${fmtExact(amount)} toward target` : "Nothing to assign"}
            </Button>
          ) : null}
        </>
      ) : null}
      {changes.length > 0 ? <ul className="flex flex-col gap-1 text-sm text-muted-foreground">{changes.map(line => <li key={line}>{line}</li>)}</ul> : null}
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

export function TargetEditor({ category, month, onDone, goal, setTarget, owedCents }: {
  owedCents?: number;
  goal?: boolean;
  category: BudgetCategoryPlan;
  month: string;
  onDone: () => void;
  setTarget: ReturnType<typeof useSetTarget>;
}) {
  const initial = category.target;
  const card = category.isCreditCardPayment;
  const [kind, setKind] = useState<TargetKind>(initial?.kind ?? (goal ? "by_date" : "monthly"));
  const [amount, setAmount] = useState(initial && !(card && initial.kind === "by_date") ? formatMajorUnits(initial.amountCents) : "");
  const [behavior, setBehavior] = useState<TargetBehavior>(initial && initial.kind !== "by_date" ? initial.behavior : "set_aside");
  const [dueDay, setDueDay] = useState(initial?.kind === "monthly" && initial.dueDay !== null ? String(initial.dueDay) : "");
  const [weekday, setWeekday] = useState(initial?.kind === "weekly" ? String(initial.weekday) : "1");
  const [dueDate, setDueDate] = useState(initial?.kind === "by_date" ? initial.dueDate : "");
  const [countPurchases, setCountPurchases] = useState(initial?.kind === "by_date" && !!initial.countPurchases);
  const [repeat, setRepeat] = useState(initial?.kind === "by_date" && initial.repeatMonths !== null ? String(initial.repeatMonths) : "");
  const [startMonth, setStartMonth] = useState(initial?.startMonth ?? "");
  const [endMonth, setEndMonth] = useState(initial?.endMonth ?? "");
  const monthsFrom = (first: string, chosen?: string) => [...new Set([...(chosen ? [chosen] : []), ...Array.from({ length: 12 }, (_, i) => shiftMonth(first, i))])].sort();
  const clearTarget = useClearTarget();

  const [submitted, setSubmitted] = useState(false);
  // A card's date target follows the debt itself, so nobody types an amount.
  const paysOff = card && kind === "by_date";
  const reading = paysOff ? { ok: true as const, minor: owedCents || initial?.amountCents || 1 } : readMajorUnits(amount);
  const amountError = submitted && !reading.ok ? majorUnitErrorText(reading.error, currencyMinorDigits()) : null;
  const dateError = submitted && !isIsoDate(dueDate) ? card ? "Choose the date to pay it off by." : "Choose the date you need the money by." : null;

  const build = (): CategoryTarget | null => {
    if (!reading.ok) return null;
    const amountCents = reading.minor;
    const months = { ...(startMonth && { startMonth }), ...(endMonth && { endMonth }) };
    switch (kind) {
      case "monthly":
        return { ...months, kind, behavior, amountCents, dueDay: dueDay === "" ? null : Number(dueDay) };
      case "weekly":
        return { ...months, kind, behavior, amountCents, weekday: Number(weekday) };
      case "by_date":
        if (!isIsoDate(dueDate)) return null;
        return { ...months, kind, ...(countPurchases && { countPurchases }), amountCents, dueDate, repeatMonths: repeat === "" ? null : Number(repeat) };
    }
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (setTarget.isPending) return;
    setSubmitted(true);
    const target = build();
    if (target === null) {
      document.getElementById(reading.ok ? "target-due-date" : "target-amount")?.focus();
      return;
    }
    setTarget.mutate({ month, categoryId: category.categoryId, target }, {
      onSuccess: () => {
        toast.add({ title: "Target saved.", type: "success" });
        onDone();
      },
      onError: (error) => toast.add({ title: errorMessage(error), type: "error" }),
    });
  };
  const remove = () => clearTarget.mutate({
    month, categoryId: category.categoryId, ...(initial?.startMonth && { startMonth: initial.startMonth }), ...(initial?.endMonth && { endMonth: initial.endMonth }),
  }, {
    onSuccess: () => {
      toast.add({ title: "Target removed.", type: "success" });
      onDone();
    },
    onError: (error) => toast.add({ title: errorMessage(error), type: "error" }),
  });

  return (
    <form onSubmit={save} className="flex flex-col gap-4 rounded-lg border bg-card p-4" aria-label="Edit target">
      {!goal && <h3 className="text-xs font-medium tracking-wide text-muted-foreground caps">{initial ? "Edit target" : "New target"}</h3>}
      {card && !goal && <p className="text-sm font-medium">{payoffTitle(category, owedCents)}</p>}
      {(!goal || card) && <Tabs value={kind} onValueChange={(value: TargetKind) => setKind(value)}>
        <TabsList className="w-full">
          <TabsTrigger value="monthly">{card ? "Every month" : "Monthly"}</TabsTrigger>
          {(!card || initial?.kind === "weekly") && <TabsTrigger value="weekly">Weekly</TabsTrigger>}
          <TabsTrigger value="by_date">By date</TabsTrigger>
        </TabsList>
      </Tabs>}
      <FieldGroup>
        {kind !== "by_date" && !card ? (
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
        {!paysOff && <Field>
          <FieldLabel htmlFor="target-amount">{card ? `Pay every ${kind === "weekly" ? "week" : "month"}` : kind === "by_date" ? countPurchases ? "Total cost" : "Amount to have" : "Amount"} ({currencySymbol()})</FieldLabel>
          <Input id="target-amount" inputMode="decimal" className="tabular-nums" value={amount} onChange={(event) => setAmount(event.target.value)}
            aria-invalid={amountError ? true : undefined} aria-describedby={amountError ? "target-amount-error" : undefined} />
          <AmountPreview value={amount} />
          <FieldError id="target-amount-error">{amountError}</FieldError>
        </Field>}
        {kind === "monthly" && !card ? (
          <Field>
            <FieldLabel htmlFor="target-due-day">By</FieldLabel>
            <NativeSelect id="target-due-day" value={dueDay} onChange={(event) => setDueDay(event.target.value)}>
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
            <NativeSelect id="target-weekday" value={weekday} onChange={(event) => setWeekday(event.target.value)}>
              {Array.from({ length: 7 }, (_, day) => (
                <NativeSelectOption key={day} value={String(day)}>{weekdayName(day)}</NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        ) : null}
        {kind === "by_date" ? (
          <>
            {!card && <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mbs-1 accent-primary" checked={countPurchases} onChange={e => setCountPurchases(e.target.checked)} />
              <span>Count purchases toward this goal
                <span className="block text-muted-foreground">{repeat ? "Includes spending after the previous due month, less refunds." :
                  "Includes all past spending in this category, less refunds. Use a dedicated category for a trip or project."}</span>
              </span>
            </label>}
            <Field>
              <FieldLabel htmlFor="target-due-date">{card ? "Pay off by" : "By"}</FieldLabel>
              <DateField id="target-due-date" value={dueDate} onValueChange={setDueDate} error={dateError} required />
            </Field>
            {!card && <Field>
              <FieldLabel htmlFor="target-repeat">Repeat</FieldLabel>
              <NativeSelect id="target-repeat" value={repeat} onChange={(event) => setRepeat(event.target.value)}>
                {REPEAT_OPTIONS.map((option) => <NativeSelectOption key={option.value} value={option.value}>{option.label}</NativeSelectOption>)}
              </NativeSelect>
            </Field>}
          </>
        ) : null}
        {!card && <Field>
          <FieldLabel htmlFor="target-start">Starts</FieldLabel>
          <NativeSelect id="target-start" value={startMonth} onChange={(event) => {
            setStartMonth(event.target.value);
            if (event.target.value > endMonth) setEndMonth("");
          }}>
            <NativeSelectOption value="">Now</NativeSelectOption>
            {monthsFrom(shiftMonth(month, 1), initial?.startMonth).map((option) => <NativeSelectOption key={option} value={option}>{titleOf(option)}</NativeSelectOption>)}
          </NativeSelect>
        </Field>}
        {!card && <Field>
          <FieldLabel htmlFor="target-end">Last month</FieldLabel>
          <NativeSelect id="target-end" value={endMonth} onChange={(event) => setEndMonth(event.target.value)}>
            <NativeSelectOption value="">No end</NativeSelectOption>
            {monthsFrom(startMonth || month, initial?.endMonth).map((option) => <NativeSelectOption key={option} value={option}>{titleOf(option)}</NativeSelectOption>)}
          </NativeSelect>
        </Field>}
      </FieldGroup>
      <div className="flex flex-wrap items-center gap-2">
        {initial ? <Button type="button" variant="danger" disabled={clearTarget.isPending} onClick={remove}>Remove</Button> : null}
        <Button type="button" variant="outline" className="ms-auto" disabled={setTarget.isPending} onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={setTarget.isPending}>Save</Button>
      </div>
    </form>
  );
}
