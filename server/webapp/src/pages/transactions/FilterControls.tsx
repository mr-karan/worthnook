import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { CalendarDays, ChevronDown, Plus, Search, SlidersHorizontal } from "lucide-react";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Sheet, SheetClose, SheetContent, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { isIsoDate } from "@/lib/dates";
import { MONEY_FLOW_LABELS, MONEY_FLOW_ORDER, RANGE_OPTIONS, STATUS_LABELS, STATUS_ORDER, TRANSACTION_TYPES, TYPE_LABELS, type CatGroup, type MoneyFlow, type RangeKey, type TransactionStatus, type TransactionType } from "./filters";
import { FilterPicker, isDimensionSet, type Choice, type FilterDimension } from "./FilterPicker";

export interface FilterState {
  rangeKey: RangeKey; customStart: string; customEnd: string;
  accountIds: string[]; categoryIds: string[]; payeeNames: string[]; tagIds: string[];
  statuses: TransactionStatus[]; types: TransactionType[];
  moneyFlow: MoneyFlow; uncategorizedOnly: boolean; search: string;
}

export interface FilterControlsProps extends FilterState {
  accounts: Choice[]; categoryGroups: CatGroup[]; payees: Choice[]; tags: Choice[]; showAccount: boolean;
  uncategorizedCount: number; layout: "bar" | "mobile";
  onRange: (key: RangeKey) => void; onCustom: (which: "start" | "end", value: string) => void;
  onAccounts: (ids: string[]) => void; onCategories: (ids: string[]) => void;
  onPayees: (names: string[]) => void; onTags: (ids: string[]) => void; onStatuses: (statuses: TransactionStatus[]) => void;
  onTypes: (types: TransactionType[]) => void;
  onMoneyFlow: (flow: MoneyFlow) => void; onToggleUncategorized: () => void; onSearch: (value: string) => void;
  /** Drops every criterion the picker owns (and only those) in one URL update. */
  onClearCriteria: () => void;
}

// Shared label maps, so the chip reads back the wording picked here.
const STATUS_CHOICES: Choice[] = STATUS_ORDER.map((id) => ({ id, label: STATUS_LABELS[id] }));
const TYPE_CHOICES: Choice[] = TRANSACTION_TYPES.map((id) => ({ id, label: TYPE_LABELS[id] }));
const MONEY_FLOW_CHOICES: Choice[] = MONEY_FLOW_ORDER.map((id) => ({ id, label: MONEY_FLOW_LABELS[id] }));

/** Period, search and the uncategorised shortcut have their own controls, so
 *  they are not dimensions. */
function pickerDimensions(props: FilterControlsProps): FilterDimension[] {
  const { accountIds, categoryIds, payeeNames, tagIds, statuses, types, moneyFlow, accounts, categoryGroups, payees, tags, showAccount, onAccounts, onCategories, onPayees, onTags, onStatuses, onTypes, onMoneyFlow } = props;
  const categories = categoryGroups.flatMap((group) => group.categories.map((category) => ({ id: category.id, label: category.name, detail: group.group })));
  const dimensions: FilterDimension[] = [
    { key: "category", label: "Category", choices: categories, selected: categoryIds, onChange: onCategories, mode: "multi" },
    { key: "payee", label: "Payee", choices: payees, selected: payeeNames, onChange: onPayees, mode: "multi" },
    { key: "tag", label: "Tag", choices: tags, selected: tagIds, onChange: onTags, mode: "multi" },
    { key: "status", label: "Status", choices: STATUS_CHOICES, selected: statuses, onChange: (next) => onStatuses(next as TransactionStatus[]), mode: "multi" },
    { key: "type", label: "Type", choices: TYPE_CHOICES, selected: types, onChange: (next) => onTypes(next as TransactionType[]), mode: "multi" },
    { key: "flow", label: "Money flow", choices: MONEY_FLOW_CHOICES, selected: [moneyFlow], onChange: (next) => onMoneyFlow((next[0] ?? "all") as MoneyFlow), mode: "single", emptyValue: "all" },
  ];
  if (showAccount) dimensions.unshift({ key: "account", label: "Account", choices: accounts, selected: accountIds, onChange: onAccounts, mode: "multi" });
  return dimensions;
}

/** The shared popover never restores focus: return it to the opener unless an
 *  outside click focused another control. */
function useReturnFocus(open: boolean, trigger: RefObject<HTMLButtonElement | null>) {
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && (document.activeElement === document.body || document.activeElement === null)) trigger.current?.focus();
    wasOpen.current = open;
  }, [open, trigger]);
}

function periodLabel(rangeKey: RangeKey, customStart: string, customEnd: string): string {
  if (rangeKey === "custom" && customStart && customEnd) return `${customStart} → ${customEnd}`;
  return RANGE_OPTIONS.find((option) => option.key === rangeKey)?.label ?? "This month";
}

/** Native date controls keep the phone date picker available without another
 *  application popover. Commit only valid dates inside the chosen range. */
function IsoDateInput({ label, value, min, max, onValueChange }: { label: string; value: string; min?: string; max?: string; onValueChange: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => { setDraft(value); }, [value]);
  const trimmed = draft.trim();
  const error = trimmed === "" || (isIsoDate(trimmed) && (!min || trimmed >= min) && (!max || trimmed <= max))
    ? null
    : !isIsoDate(trimmed) ? "Use YYYY-MM-DD." : min && trimmed < min ? `On or after ${min}.` : `On or before ${max}.`;
  const id = `filter-date-${label.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        type="date"
        className="tabular-nums"
        min={min}
        max={max}
        value={draft}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => {
          setDraft(e.target.value);
          const next = e.target.value.trim();
          if (next === "" || (isIsoDate(next) && (!min || next >= min) && (!max || next <= max))) onValueChange(next);
        }}
      />
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}

function CustomDates({ customStart, customEnd, onCustom }: Pick<FilterControlsProps, "customStart" | "customEnd" | "onCustom">) {
  return (
    <div className="flex flex-wrap gap-3">
      <IsoDateInput label="Start date" value={customStart} max={customEnd || undefined} onValueChange={(value) => onCustom("start", value)} />
      <IsoDateInput label="End date" value={customEnd} min={customStart || undefined} onValueChange={(value) => onCustom("end", value)} />
    </div>
  );
}

function PeriodControl({ rangeKey, customStart, customEnd, onRange, onCustom }: Pick<FilterControlsProps, "rangeKey" | "customStart" | "customEnd" | "onRange" | "onCustom">) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useReturnFocus(open, trigger);
  useEffect(() => { if (open) list.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus(); }, [open]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        ref={trigger}
        render={<Button variant="ghost" size="sm" />}
        aria-label={`Period: ${periodLabel(rangeKey, customStart, customEnd)}`}
      >
        <CalendarDays data-icon="inline-start" aria-hidden />
        {periodLabel(rangeKey, customStart, customEnd)}
        <ChevronDown data-icon="inline-end" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div ref={list}>
          <RadioGroup
            className="flex flex-col"
            aria-label="Period"
            value={rangeKey}
            onValueChange={(value) => {
              if (typeof value !== "string") return;
              onRange(value as RangeKey);
              if (value !== "custom") setOpen(false);
            }}
          >
            {RANGE_OPTIONS.map((option) => (
              <Label key={option.key} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent">
                <RadioGroupItem value={option.key} />
                <span>{option.label}</span>
              </Label>
            ))}
          </RadioGroup>
        </div>
        {rangeKey === "custom" ? (
          <div className="mt-3">
            <CustomDates customStart={customStart} customEnd={customEnd} onCustom={onCustom} />
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** Hidden when inactive with a zero count; an engaged one stays visible and
 *  removable even when it matches nothing. */
function UncategorisedToggle({ uncategorizedCount, uncategorizedOnly, onToggleUncategorized }: Pick<FilterControlsProps, "uncategorizedCount" | "uncategorizedOnly" | "onToggleUncategorized">) {
  if (uncategorizedCount === 0 && !uncategorizedOnly) return null;
  return (
    <Button
      variant={uncategorizedOnly ? "secondary" : "ghost"}
      size="sm"
      aria-pressed={uncategorizedOnly}
      onClick={onToggleUncategorized}
    >
      {uncategorizedCount > 0 ? (
        <span data-slot="uncategorised-dot" className="size-1.5 rounded-full bg-warning" aria-hidden />
      ) : null}
      {uncategorizedCount > 0 ? `${uncategorizedCount} uncategorised` : "Uncategorised"}
    </Button>
  );
}

function SearchField({ search, onSearch, className }: Pick<FilterControlsProps, "search" | "onSearch"> & { className?: string }) {
  return (
    <InputGroup className={cn("h-9 max-w-96 flex-1", className)}>
      <InputGroupAddon>
        <Search aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        value={search}
        placeholder="Search payee, notes, location"
        aria-label="Search transactions"
        onChange={(e) => onSearch(e.target.value)}
      />
    </InputGroup>
  );
}

/** Radio chips for the phone sheet: every value in view, one tap, no menu. */
function ChipRadios<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: { key: T; label: string }[]; onChange: (next: T) => void }) {
  return (
    <RadioGroup
      className="flex flex-wrap gap-2"
      aria-label={name}
      value={value}
      onValueChange={(next) => { if (typeof next === "string") onChange(next as T); }}
    >
      {options.map((option) => (
        <Label key={option.key} className="flex cursor-pointer items-center gap-2 rounded-2xl border px-3 py-1.5 text-sm has-data-checked:bg-accent">
          <RadioGroupItem value={option.key} />
          <span>{option.label}</span>
        </Label>
      ))}
    </RadioGroup>
  );
}

function SheetSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

export function FilterControls(props: FilterControlsProps) {
  const { rangeKey, customStart, customEnd, uncategorizedOnly, uncategorizedCount, layout, search, onRange, onCustom, onToggleUncategorized, onSearch, onClearCriteria } = props;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const sheetTrigger = useRef<HTMLButtonElement>(null);
  useReturnFocus(pickerOpen, pickerTrigger);
  useReturnFocus(sheetOpen, sheetTrigger);

  const dimensions = pickerDimensions(props);
  const criteriaCount = dimensions.filter(isDimensionSet).length;

  if (layout === "mobile") {
    const sheetCount = criteriaCount + (rangeKey !== "month" ? 1 : 0) + (uncategorizedOnly ? 1 : 0);
    return (
      <div className="flex flex-wrap items-center gap-2">
        <SearchField search={search} onSearch={onSearch} />
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetTrigger
            ref={sheetTrigger}
            render={<Button variant="outline" size="sm" />}
            data-active={sheetCount > 0 || undefined}
          >
            <SlidersHorizontal data-icon="inline-start" aria-hidden />
            Filters
            {sheetCount > 0 ? (
              <>
                {" "}
                <Badge variant="secondary" className="tabular-nums">
                  {sheetCount}
                  <span className="sr-only"> active</span>
                </Badge>
              </>
            ) : null}
          </SheetTrigger>
          <SheetContent side="right" aria-label="Filters" className="w-[22rem] max-w-[calc(100%-2rem)]">
            <SheetHeader>
              <SheetTitle>Filters</SheetTitle>
            </SheetHeader>
            <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6">
              <SheetSection title="Period">
                <ChipRadios name="Period" value={rangeKey} options={RANGE_OPTIONS} onChange={onRange} />
                {rangeKey === "custom" ? <CustomDates customStart={customStart} customEnd={customEnd} onCustom={onCustom} /> : null}
              </SheetSection>
              <SheetSection title="Narrow to">
                <FilterPicker dimensions={dimensions} onClearAll={onClearCriteria} />
                <UncategorisedToggle uncategorizedCount={uncategorizedCount} uncategorizedOnly={uncategorizedOnly} onToggleUncategorized={onToggleUncategorized} />
              </SheetSection>
            </div>
            {/* Pinned so the way back stays reachable however tall the picker grows. */}
            <SheetFooter className="border-t">
              <SheetClose render={<Button className="w-full" />}>Show results</SheetClose>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <SearchField search={search} onSearch={onSearch} />
      <div className="flex flex-wrap items-center gap-1">
        <PeriodControl rangeKey={rangeKey} customStart={customStart} customEnd={customEnd} onRange={onRange} onCustom={onCustom} />
        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger
            ref={pickerTrigger}
            render={<Button variant="outline" size="sm" />}
            data-active={criteriaCount > 0 || undefined}
          >
            <Plus data-icon="inline-start" aria-hidden />
            Filter
            {criteriaCount > 0 ? (
              <>
                {" "}
                <Badge variant="secondary" className="tabular-nums">
                  {criteriaCount}
                  <span className="sr-only"> criteria active</span>
                </Badge>
              </>
            ) : null}
          </PopoverTrigger>
          <PopoverContent align="end" className="w-80">
            <FilterPicker dimensions={dimensions} onClearAll={onClearCriteria} autoFocus />
          </PopoverContent>
        </Popover>
        <UncategorisedToggle uncategorizedCount={uncategorizedCount} uncategorizedOnly={uncategorizedOnly} onToggleUncategorized={onToggleUncategorized} />
      </div>
    </div>
  );
}
