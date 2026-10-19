import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { FieldError } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatShortDate, iso, isIsoDate, parseIsoDate } from "@/lib/dates";
import { cn } from "@/lib/utils";

function monthStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function allowed(value: string, min?: string, max?: string): boolean {
  return isIsoDate(value) && (!min || value >= min) && (!max || value <= max);
}

export interface DateFieldProps {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}

/**
 * Locale-independent date entry. The visible and submitted value is always
 * YYYY-MM-DD; the calendar is an optional aid, never the source of formatting.
 */
export function DateField({
  id,
  value,
  onValueChange,
  min,
  max,
  required,
  disabled,
  className,
  "aria-label": ariaLabel,
}: DateFieldProps) {
  const today = useMemo(() => new Date(), []);
  const [draft, setDraft] = useState(value);
  const [open, setOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  const [view, setView] = useState(() => monthStart(parseIsoDate(value) ?? today));
  const inputRef = useRef<HTMLInputElement>(null);

  const parsed = parseIsoDate(value);
  const invalid = draft !== "" && !allowed(draft, min, max);
  const error = invalid
    ? !isIsoDate(draft)
      ? /^\d{4}-\d{2}-\d{2}$/.test(draft) ? "This date does not exist." : "Use YYYY-MM-DD."
      : min && draft < min
        ? `Date must be on or after ${min}.`
        : `Date must be on or before ${max}.`
    : "";

  useEffect(() => {
    setDraft(value);
    const next = parseIsoDate(value);
    if (next) setView(monthStart(next));
  }, [value]);

  useEffect(() => {
    inputRef.current?.setCustomValidity(error);
  }, [error]);

  const commit = (next: string) => {
    setDraft(next);
    setTouched(false);
    onValueChange(next);
  };

  const selectDate = (date: Date) => {
    const next = iso(date);
    if (!allowed(next, min, max)) return;
    commit(next);
    setOpen(false);
    inputRef.current?.focus();
  };

  const minDate = min ? parseIsoDate(min) : null;
  const maxDate = max ? parseIsoDate(max) : null;

  return (
    <div className={cn("flex w-full flex-col gap-1", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <InputGroup data-slot="iso-date-control">
          <InputGroupInput
            ref={inputRef}
            id={id}
            type="text"
            value={draft}
            placeholder="YYYY-MM-DD"
            inputMode="numeric"
            autoComplete="off"
            required={required}
            disabled={disabled}
            aria-label={ariaLabel}
            aria-invalid={touched && invalid ? true : undefined}
            className="tabular-nums"
            onChange={(event) => {
              const next = event.target.value;
              setDraft(next);
              if (next === "" || allowed(next, min, max)) onValueChange(next);
            }}
            onBlur={() => setTouched(true)}
          />
          <InputGroupAddon align="inline-end">
            <PopoverTrigger
              render={<InputGroupButton size="icon-xs" />}
              aria-label="Open calendar"
              tabIndex={-1}
              disabled={disabled}
            >
              <CalendarDays aria-hidden="true" />
            </PopoverTrigger>
          </InputGroupAddon>
        </InputGroup>
        <PopoverContent className="w-auto p-3" align="start" sideOffset={6}>
          <Calendar
            mode="single"
            weekStartsOn={1}
            month={view}
            onMonthChange={setView}
            selected={parsed ?? undefined}
            onSelect={(date) => { if (date) selectDate(date); }}
            disabled={[...(minDate ? [{ before: minDate }] : []), ...(maxDate ? [{ after: maxDate }] : [])]}
            className="p-0"
          />
          <div className="mt-2 flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => selectDate(today)}
              disabled={!allowed(iso(today), min, max)}
            >
              Today · <span className="tabular-nums">{formatShortDate(today)}</span>
            </Button>
            {!required && value ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => { commit(""); setOpen(false); }}
              >
                Clear
              </Button>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>
      {touched && error ? <FieldError>{error}</FieldError> : null}
    </div>
  );
}
