import { useMemo, useState } from "react";

import { useMoveBudget, type BudgetCategoryPlan } from "@/api/budget";
import { currencySymbol, fmtCentsSigned, formatMajorUnits, parseMajorUnits } from "@/lib/money";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { useUndo } from "@/undo/UndoProvider";

/** The server sends Ready to Assign as fromCategoryId === null. */
const RTA_VALUE = "__rta__";

function pickDefaults(
  target: BudgetCategoryPlan,
  categories: BudgetCategoryPlan[],
): { from: string; to: string } {
  const others = categories.filter((c) => c.categoryId !== target.categoryId);

  if (target.availableCents < 0) {
    const donor = [...others]
      .sort((a, b) => b.availableCents - a.availableCents)
      .find((c) => c.availableCents > 0);
    return { from: donor?.categoryId ?? RTA_VALUE, to: target.categoryId };
  }

  const recipient =
    others.find((c) => c.availableCents < 0) ??
    others.find((c) => c.upcomingCents > c.availableCents) ??
    others[0];
  return { from: target.categoryId, to: recipient?.categoryId ?? target.categoryId };
}

export interface MoveMoneyPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  category: BudgetCategoryPlan;
  categories: BudgetCategoryPlan[];
  month: string;
  children: React.ReactNode;
}

export function MoveMoneyPopover({
  open,
  onOpenChange,
  category,
  categories,
  month,
  children,
}: MoveMoneyPopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={children as React.ReactElement} />
      <PopoverContent align="end" className="w-80">
        <MoveMoneyForm
          category={category}
          categories={categories}
          month={month}
          onDone={() => onOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
  );
}

export function MoveMoneyForm({
  category,
  categories,
  month,
  onDone,
}: {
  category: BudgetCategoryPlan;
  categories: BudgetCategoryPlan[];
  month: string;
  onDone: () => void;
}) {
  const move = useMoveBudget();
  const { trackMove } = useUndo();
  const defaults = useMemo(
    () => pickDefaults(category, categories),
    [category, categories],
  );

  const [amount, setAmount] = useState(() =>
    category.availableCents < 0
      ? formatMajorUnits(Math.abs(category.availableCents))
      : "",
  );
  const [from, setFrom] = useState(defaults.from);
  const [to, setTo] = useState(defaults.to);

  const cents = parseMajorUnits(amount);
  const canMove = cents !== null && from !== to;
  // Base UI resolves each trigger's text from `items`.
  const categoryItems = categories.map((c) => ({ label: c.categoryName, value: c.categoryId }));
  const sourceItems = [{ label: "Unallocated cash", value: RTA_VALUE }, ...categoryItems];

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canMove || cents === null) return;
    // Needed to undo a move sourced from unallocated cash.
    const previousToAssignedCents =
      categories.find((c) => c.categoryId === to)?.assignedCents ?? 0;
    const fromCategoryId = from === RTA_VALUE ? null : from;
    move.mutate(
      {
        month,
        fromCategoryId,
        toCategoryId: to,
        amountCents: cents,
      },
      {
        onSuccess: () => {
          trackMove({
            month,
            fromCategoryId,
            toCategoryId: to,
            amountCents: cents,
            previousToAssignedCents,
            label: `Moved ${fmtCentsSigned(cents)} to ${recipientLabel}`,
          });
          onDone();
        },
        onError: (err) =>
          toast.add({ title: err instanceof Error ? err.message : "Could not move money. Try again.", type: "error" }),
      },
    );
  }

  const recipientLabel =
    categories.find((c) => c.categoryId === to)?.categoryName ?? to;

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm">
        {category.availableCents < 0 ? (
          <>
            Cover <strong>{category.categoryName}</strong>{" "}
            <span className="tabular-nums text-money-out">{fmtCentsSigned(category.availableCents)}</span>
          </>
        ) : (
          <>
            Reallocate from <strong>{category.categoryName}</strong>
          </>
        )}
      </p>

      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="move-amount">Amount ({currencySymbol()})</FieldLabel>
          <Input
            id="move-amount"
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="Amount to reallocate"
            className="tabular-nums"
            autoFocus
          />
        </Field>

        <Field>
          <FieldLabel htmlFor="move-from">From</FieldLabel>
          <Select
            items={sourceItems}
            value={from}
            onValueChange={(value) => setFrom(value ?? RTA_VALUE)}
          >
            <SelectTrigger id="move-from" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={RTA_VALUE}>Unallocated cash</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c.categoryId} value={c.categoryId}>
                    {c.categoryName}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>

        <Field>
          <FieldLabel htmlFor="move-to">To</FieldLabel>
          <Select
            items={categoryItems}
            value={to}
            onValueChange={(value) => setTo(value ?? category.categoryId)}
          >
            <SelectTrigger id="move-to" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {categories.map((c) => (
                  <SelectItem key={c.categoryId} value={c.categoryId}>
                    {c.categoryName}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>

        {from === to ? (
          <FieldDescription>From and To must be different.</FieldDescription>
        ) : null}
      </FieldGroup>

      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone} disabled={move.isPending}>
          Cancel
        </Button>
        <Button type="submit" disabled={!canMove || move.isPending} title={`Reallocate to ${recipientLabel}`}>
          {move.isPending ? "Reallocating…" : category.availableCents < 0 ? "Cover" : "Reallocate"}
        </Button>
      </div>
    </form>
  );
}
