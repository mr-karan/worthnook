import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Link, useLocation } from "react-router";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import { formatPeriodRange } from "../overview/periodDates";
import {
  addMonths, monthLabel, RANGE_PRESETS, rangeLabel, REPORT_FILTERS, REPORTS, resolveMonths, stepRange, writeState,
  type RangeKey, type InsightsState,
} from "./insightsFilters";

export interface ChoiceGroup { label: string; choices: Array<{ id: string; label: string }> }

const OPTION_ROW = "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent";
const SEARCHABLE_FROM = 8;
const CUSTOM_MONTHS = 120;

/** Links, not buttons, so Back walks between reports. */
export function ReportTabs({ state, params }: { state: InsightsState; params: URLSearchParams }) {
  const { pathname } = useLocation();
  const activeRef = useRef<HTMLAnchorElement>(null);
  // On a phone the row scrolls; keep the open report's tab in view.
  useEffect(() => { activeRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" }); }, [state.report]);
  return (
    <nav aria-label="Reports" className="-mx-1 flex items-center gap-1 overflow-x-auto border-b">
      {REPORTS.map((report) => {
        const active = report.key === state.report;
        return (
          <Link
            key={report.key}
            ref={active ? activeRef : undefined}
            to={{ pathname, search: writeState(params, { ...state, report: report.key }).toString() }}
            aria-current={active ? "page" : undefined}
            className={cn(
              "focus-ring -mb-px inline-flex items-center rounded-sm border-b-2 border-transparent px-3 py-2 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground",
              active && "border-primary text-foreground",
            )}
          >
            {report.label}
          </Link>
        );
      })}
    </nav>
  );
}

function RangeControl({ state, currentMonth, onChange }: {
  state: InsightsState; currentMonth: string; onChange: (next: InsightsState) => void;
}) {
  const [open, setOpen] = useState(false);
  const resolved = resolveMonths(state, currentMonth);
  const preset = RANGE_PRESETS.find((option) => option.key === state.range)?.label ?? "Custom";
  const previous = stepRange(state, currentMonth, -1);
  const next = stepRange(state, currentMonth, 1);
  const months = Array.from({ length: CUSTOM_MONTHS }, (_, index) => addMonths(currentMonth, -index));
  const from = resolved.startMonth ?? addMonths(currentMonth, -11);
  const label = state.range === "custom" ? rangeLabel(from, resolved.endMonth) : preset;
  const setCustom = (start: string, end: string) => {
    onChange({ ...state, range: "custom", from: start <= end ? start : end, to: start <= end ? end : start });
  };
  return (
    <div className="flex items-center gap-1">
      <Button variant="ghost" size="icon-sm" aria-label="Previous range" disabled={previous === null}
        onClick={() => { if (previous) onChange(previous); }}>
        <ChevronLeft aria-hidden="true" />
      </Button>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button variant="outline" size="sm" />} aria-label={`Date range: ${label}`}>
          <CalendarDays data-icon="inline-start" aria-hidden="true" />
          {label}
          <ChevronDown data-icon="inline-end" aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64">
          <RadioGroup
            className="flex flex-col gap-0"
            aria-label="Date range"
            value={state.range}
            onValueChange={(value) => {
              const key = RANGE_PRESETS.find((option) => option.key === value)?.key;
              if (!key) return;
              if (key === "custom") setCustom(from, resolved.endMonth);
              else { onChange(withRange(state, key)); setOpen(false); }
            }}
          >
            {RANGE_PRESETS.map((option) => (
              <Label key={option.key} className={OPTION_ROW}>
                <RadioGroupItem value={option.key} />
                <span>{option.label}</span>
              </Label>
            ))}
          </RadioGroup>
          {state.range === "custom" ? (
            <div className="grid grid-cols-2 gap-2">
              <Label className="flex flex-col items-start gap-1 text-xs text-muted-foreground">
                From
                <NativeSelect className="w-full" value={from} onChange={(event) => setCustom(event.target.value, resolved.endMonth)}>
                  {months.map((month) => <NativeSelectOption key={month} value={month}>{monthLabel(month)}</NativeSelectOption>)}
                </NativeSelect>
              </Label>
              <Label className="flex flex-col items-start gap-1 text-xs text-muted-foreground">
                To
                <NativeSelect className="w-full" value={resolved.endMonth} onChange={(event) => setCustom(from, event.target.value)}>
                  {months.map((month) => <NativeSelectOption key={month} value={month}>{monthLabel(month)}</NativeSelectOption>)}
                </NativeSelect>
              </Label>
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
      <Button variant="ghost" size="icon-sm" aria-label="Next range" disabled={next === null}
        onClick={() => { if (next) onChange(next); }}>
        <ChevronRight aria-hidden="true" />
      </Button>
    </div>
  );
}

function withRange(state: InsightsState, range: RangeKey): InsightsState {
  return { ...state, range, from: null, to: null };
}

/** All, or a chosen set. An empty selection means all, never nothing. */
function ChoiceFilter({ noun, allLabel, groups, selected, disabled, disabledReason, onChange }: {
  noun: string; allLabel: string; groups: ChoiceGroup[]; selected: string[];
  disabled: boolean; disabledReason: string; onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const all = groups.flatMap((group) => group.choices);
  const known = selected.filter((id) => all.some((choice) => choice.id === id));
  const label = known.length === 0 ? allLabel
    : known.length === 1 ? all.find((choice) => choice.id === known[0])?.label ?? allLabel
      : `${known.length} ${noun}`;
  const needle = query.trim().toLowerCase();
  const visible = groups.map((group) => ({
    ...group,
    choices: needle ? group.choices.filter((choice) => `${choice.label} ${group.label}`.toLowerCase().includes(needle)) : group.choices,
  })).filter((group) => group.choices.length > 0);
  const toggle = (id: string, checked: boolean) => onChange(checked ? known.filter((value) => value !== id) : [...known, id]);
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" size="sm" className="max-w-56" />} disabled={disabled}
        title={disabled ? disabledReason : undefined} aria-label={`${noun}: ${disabled ? disabledReason : label}`}>
        <span className="truncate">{label}</span>
        <ChevronDown data-icon="inline-end" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 gap-2">
        {all.length >= SEARCHABLE_FROM ? (
          <InputGroup>
            <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
            <InputGroupInput type="search" value={query} placeholder={`Search ${noun.toLowerCase()}`}
              aria-label={`Search ${noun.toLowerCase()}`} onChange={(event) => setQuery(event.target.value)} />
          </InputGroup>
        ) : null}
        <div className="flex max-h-80 flex-col overflow-y-auto" role="group" aria-label={`${noun} choices`}>
          <Label className={OPTION_ROW}>
            <Checkbox checked={known.length === 0} onCheckedChange={() => onChange([])} />
            <span className="font-medium">{allLabel}</span>
          </Label>
          {visible.map((group) => (
            <div key={group.label} className="flex flex-col" role="group" aria-label={group.label}>
              {group.label ? <p className="px-2 pt-3 pb-1 text-xs font-semibold tracking-[0.07em] text-muted-foreground uppercase">{group.label}</p> : null}
              {group.choices.map((choice) => {
                const checked = known.includes(choice.id);
                return (
                  <Label key={choice.id} className={OPTION_ROW}>
                    <Checkbox checked={checked} onCheckedChange={() => toggle(choice.id, checked)} />
                    <span className="truncate">{choice.label}</span>
                  </Label>
                );
              })}
            </div>
          ))}
          {visible.length === 0 ? <p className="px-2 py-3 text-sm text-muted-foreground">No {noun.toLowerCase()} match.</p> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A filter a report cannot read is faded, not hidden. */
export function InsightsFilterBar({ state, currentMonth, shown, categories, accounts, onChange }: {
  state: InsightsState;
  currentMonth: string;
  /** The range the server answered for, when it has. */
  shown: { startDate: string; endDate: string } | undefined;
  categories: ChoiceGroup[];
  accounts: ChoiceGroup[];
  onChange: (next: InsightsState) => void;
}) {
  const filters = REPORT_FILTERS[state.report];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="group" aria-label="Report filters">
      <RangeControl state={state} currentMonth={currentMonth} onChange={onChange} />
      <ChoiceFilter noun="Categories" allLabel="All Categories" groups={categories} selected={state.categoryIds}
        disabled={!filters.categories} disabledReason="This report reads every category"
        onChange={(categoryIds) => onChange({ ...state, categoryIds })} />
      <ChoiceFilter noun="Accounts" allLabel="All Accounts" groups={accounts} selected={state.accountIds}
        disabled={!filters.accounts} disabledReason="This report reads every bank and cash account"
        onChange={(accountIds) => onChange({ ...state, accountIds })} />
      {shown ? (
        <p className="text-sm text-muted-foreground tabular-nums sm:ms-auto" aria-live="polite">
          {formatPeriodRange(shown.startDate, shown.endDate)}
        </p>
      ) : null}
    </div>
  );
}
