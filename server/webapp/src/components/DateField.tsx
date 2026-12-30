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
import { dateLocale, fullDate, iso, parseIsoDate, readDate, shortDate } from "@/lib/dates";
import { cn } from "cn";

const Calendar = lazy(() => import("@/components/ui/calendar").then(module => ({ default: module.Calendar })));

function monthStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

const inWords = (value: string) => parseIsoDate(value) ? fullDate(value) : "";

interface DateFieldProps {
  id?: string;
  /** YYYY-MM-DD, or empty while the text is not a date, so an unreadable entry never leaves the last date behind. */
  value: string;
  /** `settled` is false while the text may still grow, as 5/1/20 may become 5/1/2027. */
  onValueChange: (value: string, settled: boolean) => void;
  required?: boolean;
  disabled?: boolean;
  /** Shown unless the text itself has a problem to name. */
  error?: string | null;
  className?: string;
  "aria-label"?: string;
}

/** Shows a date in words and reads what people type. While the text is not those words, they are shown under it. */
export function DateField({
  id,
  value,
  onValueChange,
  required,
  disabled,
  error,
  className,
  "aria-label": ariaLabel,
}: DateFieldProps) {
  const today = useMemo(() => new Date(), []);
  const [draft, setDraft] = useState(() => inWords(value));
  const [open, setOpen] = useState(false);
  const [touched, setTouched] = useState(false);
  const [view, setView] = useState(() => monthStart(parseIsoDate(value) ?? today));
  const inputRef = useRef<HTMLInputElement>(null);
  const unsettled = useRef(false);

  const reading = readDate(draft, today);
  const typed = "date" in reading ? reading.date : "";
  const problem = draft.trim() !== "" && "error" in reading ? reading.error : null;
  const shownError = (touched || error) && problem ? problem : error;
  const words = inWords(typed);
  const noteId = id ? `${id}-note` : undefined;

  useEffect(() => {
    if (value !== typed) setDraft(inWords(value));
    const next = parseIsoDate(value);
    if (next) setView(monthStart(next));
  }, [value]);

  const settle = () => {
    if (unsettled.current && typed) onValueChange(typed, true);
    unsettled.current = false;
  };

  const selectDate = (date: Date) => {
    const next = iso(date);
    setDraft(fullDate(next));
    setTouched(false);
    unsettled.current = false;
    onValueChange(next, true);
    setOpen(false);
    inputRef.current?.focus();
  };

  return (
    <div className={cn("flex w-full flex-col gap-1", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <InputGroup data-slot="date-control">
          <InputGroupInput
            ref={inputRef}
            id={id}
            type="text"
            value={draft}
            placeholder={dateLocale() === "en-US" ? "Month day, year" : "Day month year"}
            autoComplete="off"
            aria-required={required}
            disabled={disabled}
            aria-label={ariaLabel}
            aria-invalid={shownError ? true : undefined}
            aria-describedby={noteId}
            className="tabular-nums"
            onChange={(event) => {
              const raw = event.target.value;
              const next = /^\d{5,8}$/.test(raw) || /^\d{4}-\d{3,4}$/.test(raw)
                ? raw.replace("-", "").replace(/^(\d{4})(\d{1,2})(\d{0,2})$/, (_, year, month, day) =>
                  year + "-" + month + (day ? "-" + day : ""))
                : raw;
              setDraft(next);
              setTouched(false);
              const read = readDate(next, today);
              const date = "date" in read ? read.date : "";
              const settled = next.trim() === "" || parseIsoDate(next) !== null;
              unsettled.current = !settled;
              if (date !== value) onValueChange(date, settled);
            }}
            onKeyDown={(event) => { if (event.key === "Enter") settle(); }}
            onBlur={() => {
              setTouched(true);
              settle();
            }}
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
        <PopoverContent className="w-auto p-3" align="start" sideOffset={6} initialFocus={false}>
          <Suspense fallback={<p role="status">Loading calendar…</p>}>
            <Calendar
              mode="single"
              autoFocus
              weekStartsOn={1}
              month={view}
              onMonthChange={setView}
              selected={parseIsoDate(value) ?? undefined}
              onSelect={(date) => { if (date) selectDate(date); }}
              className="p-0"
            />
          </Suspense>
          <div className="mbs-2 flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => selectDate(today)}
            >
              Today · <span className="tabular-nums">{shortDate(iso(today))}</span>
            </Button>
          </div>
        </PopoverContent>
      </Popover>
      {shownError ? <FieldError id={noteId}>{shownError}</FieldError>
        : words && words !== draft ? <p id={noteId} role="status" className="text-sm text-muted-foreground tabular-nums">{words}</p> : null}
    </div>
  );
}
