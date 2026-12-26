import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";

import type { BudgetCategoryPlan, BudgetPlan } from "@/api/budget";
import { type Comparison, type PlanChange, type PlanPreview, type ReviewInput, type Scenario, useApplyPlan, usePlanPreview } from "@/api/planning";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { monthTitle } from "@/lib/dates";
import { currencyMinorDigits, currencySymbol, fmtCents, fmtCentsSigned, formatMajorUnits, majorUnitErrorText, readMajorUnits } from "@/lib/money";
import { useUndo } from "@/undo/UndoProvider";

export type Review =
  | { kind: "move"; category: BudgetCategoryPlan }
  | { kind: "purchase" }
  | { kind: "payday" }
  | { kind: "proposal"; input: ReviewInput | null };

const READY = "ready";
const AUTO = "auto";
const REASON = { bill: "Bills", overspent: "Overspending", target: "Target", average: "Average spending", move: "", custom: "" };

function Balance({ label, before, after, note, goal }: {
  label: string;
  before: number;
  after: number;
  note?: string;
  goal?: PlanChange;
}) {
  const delay = goal?.goalDelayDays;
  return <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2.5">
    <dt className="min-w-0 wrap-anywhere font-medium">{label}{note && <span className="ms-2 text-xs text-muted-foreground">{note}</span>}</dt>
    <dd className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2 tabular-nums">
      <span className="text-muted-foreground">{fmtCentsSigned(before)}</span>
      <ArrowRight className="size-3.5 text-muted-foreground" aria-label="becomes" />
      <strong className={after < 0 ? "text-money-out" : ""}>{fmtCentsSigned(after)}</strong>
    </dd>
    {goal && delay != null && delay !== 0 && (
      <dd className="basis-full text-xs text-muted-foreground">
        About {Math.abs(delay)} {Math.abs(delay) === 1 ? "day" : "days"} {delay > 0 ? "later" : "earlier"}
        {goal.monthlyPaceCents !== null && <> at {fmtCents(goal.monthlyPaceCents)} a month</>}.
      </dd>
    )}
  </div>;
}

function Consequences({ result, adjust }: { result: PlanPreview; adjust?: () => void }) {
  const { scenario, changes, shortCents } = result;
  const purchase = scenario.kind === "purchase";
  const target = purchase ? changes.find(c => c.categoryId === scenario.categoryId) : undefined;
  return <section className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 wrap-anywhere" aria-label="Preview" aria-live="polite">
    {purchase && scenario.months && scenario.months > 1 && result.purchaseTotalCents !== undefined && <p>
      You’d need <strong>{fmtCents(result.purchaseTotalCents)}</strong> now for {scenario.months} payments of {fmtCents(scenario.amountCents)}.
    </p>}
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h3 className="eyebrow">{purchase ? "Available after purchase" : "After funding"}</h3>
      {adjust && <Button variant="link" size="sm" className="px-0" onClick={adjust}>Adjust amounts</Button>}
    </div>
    {(changes.length > 0 || scenario.kind === "payday") && <dl className="divide-y rounded-xl border bg-card px-3">
      {result.readyBeforeCents !== result.readyAfterCents || scenario.kind === "payday"
        ? <Balance label="Ready to Assign" before={result.readyBeforeCents} after={result.readyAfterCents} /> : null}
      {changes.map(c => <Balance key={c.categoryId} label={c.categoryName}
        before={c.beforeCents} after={c.afterCents} note={REASON[c.reason]} goal={c} />)}
    </dl>}
    {shortCents > 0 && <p className="font-medium text-money-out">{fmtCents(shortCents)} still needed.</p>}
    {result.warnings.map((warning, index) => <p className="rounded-lg bg-warning-soft px-3 py-2 text-foreground" key={index}>{warning}</p>)}
    {changes.length === 0 && shortCents === 0 && <p>No changes needed.</p>}
    {purchase && shortCents === 0 && !result.canApply && <p>This already fits your plan.</p>}
    {target && result.canApply && <p>
      Add <strong>{fmtCents(target.assignedCents - target.previousAssignedCents)}</strong> to {target.categoryName}. No expense will be recorded.
    </p>}
  </section>;
}

type Option = Comparison["options"][number];

function Tradeoff({ preview }: { preview: PlanPreview }) {
  if (preview.shortCents > 0) return <strong className="text-money-out">{fmtCents(preview.shortCents)} short</strong>;
  const delayed = preview.changes.filter(c => (c.goalDelayDays ?? 0) > 0)
    .sort((a, b) => (b.goalDelayDays ?? 0) - (a.goalDelayDays ?? 0))[0];
  if (delayed) return <span className="font-semibold text-foreground">{delayed.categoryName} ~{delayed.goalDelayDays} {delayed.goalDelayDays === 1 ? "day" : "days"} later</span>;
  if (!preview.canApply && preview.scenario.kind === "purchase") return "Already covered";
  const donor = preview.changes.find(c => c.assignedCents < c.previousAssignedCents);
  if (donor) return <>{fmtCents(donor.previousAssignedCents - donor.assignedCents)} from {donor.categoryName}</>;
  return <>{fmtCents(preview.readyAfterCents)} left to assign</>;
}

function Options({ options, selected, choose }: {
  options: Comparison["options"];
  selected: Option | null;
  choose: (option: Option) => void;
}) {
  return <fieldset className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
    <legend className="mb-2 text-sm font-medium">Choose a plan to review</legend>
    {options.map((option, index) => {
      const { name, preview } = option;
      return <label key={name} className="flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 hover:bg-muted active:bg-accent has-checked:border-primary has-checked:bg-money-in-soft">
        <input className="size-4 shrink-0 accent-primary" type="radio" name="plan" checked={selected === option}
          onChange={() => choose(option)} aria-label={name} aria-describedby={"effect-" + index} />
        <span className="grid min-w-0 gap-0.5 wrap-anywhere">
          <span className="font-semibold">{name}</span>
          <span id={"effect-" + index} className="text-xs text-muted-foreground tabular-nums">
            {preview.purchaseTotalCents !== undefined && <>{fmtCents(preview.purchaseTotalCents)} up front · </>}
            <Tradeoff preview={preview} />
          </span>
        </span>
      </label>;
    })}
  </fieldset>;
}

function PinnedPrice({ pinned, current, amount, onSlide, onClear }: {
  pinned: PlanPreview;
  current?: PlanPreview;
  amount: number | null;
  onSlide: (text: string) => void;
  onClear: () => void;
}) {
  if (pinned.scenario.kind !== "purchase") return null;
  const { amountCents, months } = pinned.scenario;
  const total = pinned.purchaseTotalCents ?? amountCents;
  const difference = current?.purchaseTotalCents !== undefined ? current.purchaseTotalCents - total : null;
  const max = Math.min(Number.MAX_SAFE_INTEGER, 2 * amountCents);
  return <aside className="rounded-lg bg-muted p-3" aria-label="Pinned option">
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <span className="font-medium">Pinned · {fmtCents(total)}</span>
      <Button size="xs" variant="link" onClick={onClear}>Unpin</Button>
    </div>
    <p className="min-h-5 text-sm tabular-nums" aria-live="polite">
      {difference === null ? null : difference === 0 ? "Same cost up front" :
        <>{fmtCents(Math.abs(difference))} {difference > 0 ? "more" : "less"} up front</>}
    </p>
    <p className="wrap-anywhere text-xs text-muted-foreground">
      {months && months > 1 && <>{months} × {fmtCents(amountCents)} · </>}
      {pinned.changes.map(c => c.categoryName + " " + fmtCentsSigned(c.afterCents)).join(" · ")}
      {pinned.shortCents > 0 && <> · {fmtCents(pinned.shortCents)} short</>}
    </p>
    {amount && amount <= max && <input className="mt-2 block w-full cursor-pointer accent-primary" type="range"
      aria-label="Try another price" min={1} max={max} value={amount} aria-valuetext={fmtCents(amount)}
      onChange={e => onSlide(formatMajorUnits(e.target.valueAsNumber))} />}
  </aside>;
}

type Draft = Record<string, string>;

function adjusted(draft: Draft): Scenario | null {
  const assignments = [];
  for (const [categoryId, value] of Object.entries(draft)) {
    const amount = readMajorUnits(value, { allowZero: true, allowNegative: true });
    if (!amount.ok) return null;
    assignments.push({ categoryId, assignedCents: amount.minor });
  }
  return assignments.length > 0 ? { kind: "assign", assignments } : null;
}

function AssignmentEditor({ categories, draft, onEdit }: {
  categories: BudgetCategoryPlan[];
  draft: Draft;
  onEdit: (value: Draft) => void;
}) {
  return <div className="grid gap-2">
    <p className="eyebrow">Total assigned this month ({currencySymbol()})</p>
    {categories.filter(c => draft[c.categoryId] !== undefined).map(c => {
      const amount = readMajorUnits(draft[c.categoryId], { allowZero: true, allowNegative: true });
      return <label key={c.categoryId} className="grid grid-cols-[minmax(0,1fr)_minmax(6rem,40%)] items-center gap-x-3">
        <span className="wrap-anywhere">{c.categoryName}</span>
        <Input inputMode="decimal" value={draft[c.categoryId]} aria-invalid={!amount.ok} className="text-end tabular-nums"
          onChange={e => onEdit({ ...draft, [c.categoryId]: e.target.value })} />
        {!amount.ok && <span className="col-span-2 text-xs text-destructive">{majorUnitErrorText(amount.error, currencyMinorDigits())}</span>}
      </label>;
    })}
    {categories.some(c => draft[c.categoryId] === undefined) && <NativeSelect className="w-full" aria-label="Add another category" value="" onChange={event => {
      const category = categories.find(c => c.categoryId === event.target.value);
      if (category) onEdit({ ...draft, [category.categoryId]: formatMajorUnits(category.assignedCents) });
    }}>
      <option value="">Add another category…</option>
      {categories.filter(c => draft[c.categoryId] === undefined).map(c => <option key={c.categoryId} value={c.categoryId}>{c.categoryName}</option>)}
    </NativeSelect>}
  </div>;
}

function toDraft(changes: PlanChange[]) {
  return Object.fromEntries(changes.map(c => [c.categoryId, formatMajorUnits(c.assignedCents)]));
}

export function PlanReview({ plan, review, onClose }: { plan: BudgetPlan; review: Review; onClose: () => void }) {
  const all = plan.groups.flatMap(group => group.categories);
  const categories = review.kind === "purchase" ? all.filter(c => !c.isCreditCardPayment) : all;
  const move = review.kind === "move" ? review.category : null;
  const cover = move !== null && move.availableCents < 0;
  const [amount, setAmount] = useState(() => cover ? formatMajorUnits(-move.availableCents) : "");
  const [from, setFrom] = useState(move && !cover && !move.isCreditCardPayment ? move.categoryId : AUTO);
  const [to, setTo] = useState(() => cover || move?.isCreditCardPayment ? move.categoryId : review.kind === "purchase" ? "" :
    categories.find(c => c.availableCents < 0)?.categoryId ?? "");
  const [months, setMonths] = useState(1);
  const [choice, setChoice] = useState<Option | null>(null);
  const [comparison, setComparison] = useState<PlanPreview | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const reading = readMajorUnits(amount);
  const valid = from !== to && categories.some(c => c.categoryId === to) && reading.ok;
  const source = from === AUTO ? {} : { fromCategoryId: from === READY ? null : from };
  const scenario: Scenario | null = draft ? adjusted(draft)
    : review.kind === "proposal" ? null
    : review.kind === "payday" ? { kind: "payday" }
    : !valid ? null
    : review.kind === "purchase"
      ? { kind: "purchase", categoryId: to, amountCents: reading.minor, ...(months > 1 && { months }), ...source }
      : { kind: "cover", categoryId: to, amountCents: reading.minor, ...source };
  const proposal = review.kind === "proposal" ? review.input : null;
  const badLink = review.kind === "proposal" && proposal?.month !== plan.month;
  const comparing = proposal && "options" in proposal;
  // While typing or dragging, suppress requests and prevent applying the previous price.
  const [settled, setSettled] = useState({ amount, draft });
  const editing = settled.amount !== amount || settled.draft !== draft;
  useEffect(() => {
    if (!editing) return;
    const timer = setTimeout(() => setSettled({ amount, draft }), 180);
    return () => clearTimeout(timer);
  }, [amount, draft, editing]);
  const apply = useApplyPlan({ closePreview: true });
  const preview = usePlanPreview(badLink || editing ? null : proposal ?? (scenario ? { month: plan.month, scenario } : null));
  const { trackPlan } = useUndo();
  const options = preview.data && "options" in preview.data ? preview.data.options : null;
  const result = preview.data && "scenario" in preview.data ? preview.data
    : choice && options?.includes(choice) ? choice.preview : undefined;
  const title = comparing ? "Compare plans" : review.kind === "proposal" ? "Review proposed changes" : review.kind === "payday" ? "Plan payday"
    : review.kind === "purchase" ? "What if I spend…" : cover ? "Cover overspending" : "Move money";
  const purchase = result?.scenario.kind === "purchase" ? result.scenario : null;
  const submitLabel = review.kind === "purchase" || purchase ? "Apply funding only" : review.kind === "move" ? cover ? "Cover" : "Move money" : "Apply plan";
  const blocked = !result?.canApply || preview.isFetching || preview.isError || apply.isPending || apply.isError;
  const submit = () => {
    if (!result || blocked) return;
    apply.mutate(result, { onSuccess: ({ undo }) => {
      trackPlan({ undo, label: purchase ? "Funding updated" : review.kind === "move" ? "Money moved" : "Plan updated" });
      onClose();
    } });
  };

  return <Dialog open onOpenChange={open => { if (!open && !apply.isPending) onClose(); }}>
    <DialogContent className="top-[max(1rem,50dvh-20rem)] [max-block-size:min(100dvh-2rem,50dvh+19rem)] min-w-0 translate-y-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-clip p-0 sm:max-w-lg" showCloseButton={!apply.isPending}>
      <DialogHeader className="gap-1 border-be px-5 py-4 pe-14">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{monthTitle(new Date(plan.month + "-01T12:00:00"))} · {review.kind === "payday"
          ? "Cover bills and goals first, then everyday spending." : "Preview only until you apply."}</DialogDescription>
      </DialogHeader>
      <div className="focus-ring min-h-0 overflow-y-auto overscroll-contain px-5 py-4 -outline-offset-2" tabIndex={0}>
        <fieldset disabled={apply.isPending} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4" onChange={() => { if (apply.isError) apply.reset(); }}>
          {draft ? <AssignmentEditor categories={categories} draft={draft} onEdit={setDraft} />
            : (move || review.kind === "purchase") && <>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                <label className="grid min-w-0 gap-1.5 font-medium">Amount ({currencySymbol()})
                  <Input autoFocus inputMode="decimal" placeholder="0" className="h-12 text-xl font-semibold tabular-nums md:text-xl"
                    value={amount} aria-invalid={!!amount && !reading.ok} onChange={e => setAmount(e.target.value)} />
                  {amount && !reading.ok && <span className="text-xs text-destructive">{majorUnitErrorText(reading.error, currencyMinorDigits())}</span>}
                </label>
                {review.kind === "purchase" && <label className="grid gap-1.5">Set aside for
                  <NativeSelect className="[&_select]:h-12" value={months} onChange={e => setMonths(Number(e.target.value))}>
                    <option value={1}>Once</option>
                    {Array.from({ length: 11 }, (_, i) => <option key={i} value={i + 2}>{i + 2} months</option>)}
                  </NativeSelect>
                </label>}
              </div>
              <label className="grid min-w-0 gap-1.5">{move ? "To" : "Category"}
                <NativeSelect className="w-full" value={to} onChange={e => setTo(e.target.value)}>
                  <option value="">Choose a category…</option>
                  {categories.map(c => <option key={c.categoryId} value={c.categoryId}>{c.categoryName}</option>)}
                </NativeSelect>
              </label>
              <label className="grid min-w-0 gap-1.5">{move ? "From" : "Cover any gap from"}
                <NativeSelect className="w-full" value={from} onChange={e => setFrom(e.target.value)}>
                  <option value={AUTO}>Unassigned, then other categories</option>
                  <option value={READY}>Ready to Assign · {fmtCents(plan.readyToAssign)}</option>
                  {all.map(c => <option key={c.categoryId} value={c.categoryId} disabled={to === c.categoryId || c.isCreditCardPayment}>
                    {c.categoryName} · {fmtCentsSigned(c.availableCents)}
                  </option>)}
                </NativeSelect>
                {from === to && <span className="text-destructive">Choose a different source.</span>}
              </label>
            </>}
          {badLink && <p role="alert">This proposal is invalid or belongs to another month.</p>}
          {comparison && <PinnedPrice pinned={comparison} current={result} amount={reading.ok ? reading.minor : null}
            onSlide={setAmount} onClear={() => setComparison(null)} />}
          {(preview.isFetching && !preview.data) || (editing && scenario) ? <div role="status" className="flex items-center gap-2"><Spinner /> Checking your plan…</div>
            : preview.isError ? <p role="alert" className="text-destructive">{preview.error.message}</p>
            : <>
              {options && <Options options={options} selected={choice} choose={setChoice} />}
              {result && <>
                {purchase && review.kind === "proposal" && <p>Purchase · <strong>{fmtCents(purchase.amountCents)}</strong> in {all.find(c => c.categoryId === purchase.categoryId)?.categoryName}</p>}
                <Consequences result={result} adjust={!draft && review.kind === "payday"
                  ? () => { apply.reset(); setDraft(toDraft(result.changes)); } : undefined} />
                {review.kind === "purchase" && !comparison && <Button variant="link" size="sm" className="justify-self-start px-0"
                  onClick={() => setComparison(result)}>Pin this price to compare</Button>}
              </>}
            </>}
        </fieldset>
        {apply.isError && <p role="alert" className="text-destructive">{apply.error.message}</p>}
      </div>
      <DialogFooter className="flex-row flex-wrap justify-end border-bs bg-muted/40 px-5 py-3">
        <Button variant="outline" disabled={apply.isPending} onClick={onClose}>{review.kind === "proposal" ? "Discard" : "Cancel"}</Button>
        {(apply.isError || preview.isError) && !badLink
          ? <Button onClick={() => { apply.reset(); setChoice(null); void preview.refetch(); }} disabled={preview.isFetching}>Refresh preview</Button>
          : !badLink && <Button disabled={blocked} onClick={submit}>{apply.isPending ? "Applying…" : submitLabel}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
