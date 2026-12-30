import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { CalendarDays, ChevronDown, Plus, Search, SlidersHorizontal } from "lucide-react";

import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { DateField } from "@/components/DateField";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Sheet, SheetClose, SheetContent, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { fullDate } from "@/lib/dates";
import { formatOpenRange } from "../overview/periodDates";
import { MONEY_FLOW_LABELS, MONEY_FLOW_ORDER, RANGE_OPTIONS, STATUS_LABELS, STATUS_ORDER, TRANSACTION_TYPES, TYPE_LABELS, type CatGroup, type MoneyFlow, type RangeKey, type TransactionStatus, type TransactionType } from "./filters";
import { FilterPicker, isDimensionSet, type Choice, type FilterDimension } from "./FilterPicker";

export interface FilterState {
  rangeKey: RangeKey; customStart: string; customEnd: string;
  accountIds: string[]; categoryIds: string[]; exceptCategoryIds: string[]; payeeNames: string[];
  tags: string[]; exceptTags: string[]; createdBy: string[];
  statuses: TransactionStatus[]; types: TransactionType[];
  moneyFlow: MoneyFlow; uncategorizedOnly: boolean; search: string;
}

export interface FilterControlsProps extends FilterState {
  accounts: Choice[]; categoryGroups: CatGroup[]; payees: Choice[]; tagChoices: Choice[]; people: Choice[];
  uncategorizedCount: number; layout: "bar" | "mobile";
  onRange: (key: RangeKey) => void; onCustom: (which: "start" | "end", value: string) => void;
  onAccounts: (ids: string[]) => void; onCategories: (ids: string[]) => void; onExceptCategories: (ids: string[]) => void;
  onPayees: (names: string[]) => void; onPayeeSearch?: (query: string) => void; onStatuses: (statuses: TransactionStatus[]) => void;
  onTypes: (types: TransactionType[]) => void; onTags: (tags: string[]) => void; onExceptTags: (tags: string[]) => void; onCreatedBy: (ids: string[]) => void;
  onMoneyFlow: (flow: MoneyFlow) => void; onToggleUncategorized: () => void; onSearch: (value: string) => void;
  onClearCriteria: () => void;
}

const STATUS_CHOICES: Choice[] = STATUS_ORDER.map((id) => ({ id, label: STATUS_LABELS[id] }));
const TYPE_CHOICES: Choice[] = TRANSACTION_TYPES.map((id) => ({ id, label: TYPE_LABELS[id] }));
const MONEY_FLOW_CHOICES: Choice[] = MONEY_FLOW_ORDER.map((id) => ({ id, label: MONEY_FLOW_LABELS[id] }));

function pickerDimensions(props: FilterControlsProps): FilterDimension[] {
  const { accountIds, categoryIds, exceptCategoryIds, payeeNames, statuses, types, moneyFlow, tags, exceptTags, accounts, categoryGroups, payees, tagChoices, onAccounts, onCategories, onExceptCategories, onPayees, onPayeeSearch, onStatuses, onTypes, onMoneyFlow, onTags, onExceptTags } = props;
  const categories = categoryGroups.flatMap((group) => group.categories.map((category) => ({ id: category.id, label: category.name, detail: group.group })));
  return [
    { key: "account", label: "Account", choices: accounts, selected: accountIds, onChange: onAccounts, mode: "multi" },
    { key: "category", label: "Category", choices: categories, selected: categoryIds, onChange: onCategories, mode: "multi" },
    { key: "except", label: "Except category", choices: categories, selected: exceptCategoryIds, onChange: onExceptCategories, mode: "multi" },
    { key: "payee", label: "Payee", choices: payees, selected: payeeNames, onChange: onPayees, mode: "multi", onSearch: onPayeeSearch },
    ...(tagChoices.length > 0 ? [
      { key: "tag", label: "Tag", choices: tagChoices, selected: tags, onChange: onTags, mode: "multi" as const },
      { key: "exceptTag", label: "Except tag", choices: tagChoices, selected: exceptTags, onChange: onExceptTags, mode: "multi" as const },
    ] : []),
    ...(props.people.length > 1 || props.createdBy.length > 0
      ? [{ key: "createdBy", label: "Logged by", choices: props.people, selected: props.createdBy, onChange: props.onCreatedBy, mode: "multi" as const }] : []),
    { key: "status", label: "Status", choices: STATUS_CHOICES, selected: statuses, onChange: (next) => onStatuses(next as TransactionStatus[]), mode: "multi" },
    { key: "type", label: "Type", choices: TYPE_CHOICES, selected: types, onChange: (next) => onTypes(next as TransactionType[]), mode: "multi" },
    { key: "flow", label: "Money flow", choices: MONEY_FLOW_CHOICES, selected: [moneyFlow], onChange: (next) => onMoneyFlow((next[0] ?? "all") as MoneyFlow), mode: "single", emptyValue: "all" },
  ];
}

/** The shared popover never restores focus, so return it to the opener unless an outside click focused another control. */
function useReturnFocus(open: boolean, trigger: RefObject<HTMLButtonElement | null>) {
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open && (document.activeElement === document.body || document.activeElement === null)) trigger.current?.focus();
    wasOpen.current = open;
  }, [open, trigger]);
}

function periodLabel(rangeKey: RangeKey, customStart: string, customEnd: string): string {
  if (rangeKey === "custom" && (customStart || customEnd)) return formatOpenRange(customStart, customEnd);
  return RANGE_OPTIONS.find((option) => option.key === rangeKey)?.label ?? "This month";
}

function RangeDate({ label, value, min, max, onValueChange }: { label: string; value: string; min?: string; max?: string; onValueChange: (value: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const id = `filter-date-${label.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <DateField id={id} value={value} error={error} onValueChange={(next, settled) => {
        // Each change searches again, so wait until the date is finished.
        if (!settled) return setError(null);
        const problem = !next ? null
          : min && next < min ? `Choose ${fullDate(min)} or later.`
            : max && next > max ? `Choose ${fullDate(max)} or earlier.` : null;
        setError(problem);
        if (!problem && next !== value) onValueChange(next);
      }} />
    </Field>
  );
}

function CustomDates({ customStart, customEnd, onCustom }: Pick<FilterControlsProps, "customStart" | "customEnd" | "onCustom">) {
  return (
    <div className="flex flex-wrap gap-3">
      <div className="w-40"><RangeDate label="Start date" value={customStart} max={customEnd || undefined} onValueChange={(value) => onCustom("start", value)} /></div>
      <div className="w-40"><RangeDate label="End date" value={customEnd} min={customStart || undefined} onValueChange={(value) => onCustom("end", value)} /></div>
    </div>
  );
}

function PeriodControl({ rangeKey, customStart, customEnd, onRange, onCustom }: Pick<FilterControlsProps, "rangeKey" | "customStart" | "customEnd" | "onRange" | "onCustom">) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // Arrow keys only move through the list. Space, Enter or a click chooses.
  const [reading, setReading] = useState<RangeKey | null>(null);
  const arrow = useRef(false);
  useEffect(() => { if (open) setReading(null); }, [open]);
  const choose = (key: RangeKey) => {
    setReading(null);
    if (key !== rangeKey) onRange(key);
    if (key !== "custom") setOpen(false);
  };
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
        <div ref={list}
          onKeyDownCapture={(event) => {
            arrow.current = event.key.startsWith("Arrow");
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            choose(reading ?? rangeKey);
          }}
          onPointerDownCapture={() => { arrow.current = false; }}>
          <RadioGroup
            className="flex flex-col"
            aria-label="Period"
            value={reading ?? rangeKey}
            onValueChange={(value) => {
              if (arrow.current) setReading(value as RangeKey);
              else choose(value as RangeKey);
            }}
          >
            {RANGE_OPTIONS.map((option) => (
              <Label key={option.key} variant="option">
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
    <InputGroup size="input" className={cn("max-w-96 flex-1", className)}>
      <InputGroupAddon>
        <Search aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        value={search}
        placeholder="Search transactions"
        aria-label="Search transactions"
        onChange={(e) => onSearch(e.target.value)}
      />
    </InputGroup>
  );
}

function ChipRadios<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: { key: T; label: string }[]; onChange: (next: T) => void }) {
  return (
    <RadioGroup
      className="flex flex-wrap gap-2"
      aria-label={name}
      value={value}
      onValueChange={(next) => { if (typeof next === "string") onChange(next as T); }}
    >
      {options.map((option) => (
        <Label key={option.key} variant="chip">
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
            <div className="flex flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-6">
              <SheetSection title="Period">
                <ChipRadios name="Period" value={rangeKey} options={RANGE_OPTIONS} onChange={onRange} />
                {rangeKey === "custom" ? <CustomDates customStart={customStart} customEnd={customEnd} onCustom={onCustom} /> : null}
              </SheetSection>
              <SheetSection title="Narrow to">
                <FilterPicker dimensions={dimensions} onClearAll={onClearCriteria} />
                <UncategorisedToggle uncategorizedCount={uncategorizedCount} uncategorizedOnly={uncategorizedOnly} onToggleUncategorized={onToggleUncategorized} />
              </SheetSection>
            </div>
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
                  <span className="sr-only"> active</span>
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
