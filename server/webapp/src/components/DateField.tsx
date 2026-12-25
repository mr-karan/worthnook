import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatShortDate, iso, isIsoDate, parseIsoDate } from "@/lib/dates";
import { cn } from "cn";

const Calendar = lazy(() => import("@/components/ui/calendar").then(module => ({ default: module.Calendar })));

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

/** The visible and submitted value is always YYYY-MM-DD, whatever the locale. */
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
              const raw = event.target.value;
              const next = /^\d{5,8}$/.test(raw) || /^\d{4}-\d{3,4}$/.test(raw)
                ? raw.replace("-", "").replace(/^(\d{4})(\d{1,2})(\d{0,2})$/, (_, year, month, day) =>
                  year + "-" + month + (day ? "-" + day : ""))
                : raw;
              setDraft(next);
              if (next === "" || allowed(next, min, max)) onValueChange(next);
            }}
            onBlur={() => setTouched(true)}
          />
          <InputGroupAddon align="inline-end">
            <PopoverTrigger
              render={<InputGroupButton size="icon-xs" />}
              aria-label="Open calendar"
              disabled={disabled}
            >
              <CalendarDays aria-hidden="true" />
            </PopoverTrigger>
          </InputGroupAddon>
        </InputGroup>
        <PopoverContent className="w-auto p-3" align="start" sideOffset={6}>
          <Suspense fallback={<p role="status">Loading calendar…</p>}>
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
          </Suspense>
          <div className="mbs-2 flex items-center justify-between gap-2">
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
