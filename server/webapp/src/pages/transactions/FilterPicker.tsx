import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";

export type Choice = { id: string; label: string; detail?: string };

/** `multi` values OR within the criterion; a `single` dimension's `emptyValue` means no criterion. */
export interface FilterDimension {
  key: string;
  label: string;
  choices: Choice[];
  selected: string[];
  onChange: (next: string[]) => void;
  mode: "multi" | "single";
  emptyValue?: string;
  /** Set when the caller searches the server for choices; `choices` then holds the latest answer. */
  onSearch?: (query: string) => void;
}

const SEARCHABLE_FROM = 8;

const OPTION_ROW = "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent";

export function isDimensionSet(dimension: FilterDimension): boolean {
  return dimension.mode === "single"
    ? dimension.selected[0] !== undefined && dimension.selected[0] !== dimension.emptyValue
    : dimension.selected.length > 0;
}

function summarise(dimension: FilterDimension): string {
  if (!isDimensionSet(dimension)) return "Any";
  if (dimension.selected.length === 1) {
    return dimension.choices.find((choice) => choice.id === dimension.selected[0])?.label ?? dimension.selected[0];
  }
  return `${dimension.selected.length} selected`;
}

export function FilterPicker({ dimensions, onClearAll, autoFocus = false }: {
  dimensions: FilterDimension[];
  onClearAll: () => void;
  autoFocus?: boolean;
}) {
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const optionsRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<string | null>(null);
  const firstKey = dimensions[0]?.key;

  const active = dimensions.find((dimension) => dimension.key === activeKey) ?? null;
  const anySet = dimensions.some(isDimensionSet);

  useEffect(() => {
    if (activeKey !== null) return;
    const key = returnTo.current ?? (autoFocus ? firstKey : undefined);
    returnTo.current = null;
    if (key) rowRefs.current.get(key)?.focus();
  }, [autoFocus, activeKey, firstKey]);

  useEffect(() => {
    if (activeKey === null) return;
    (searchRef.current
      ?? optionsRef.current?.querySelector<HTMLElement>('[role="checkbox"], [role="radio"]')
      ?? backRef.current)?.focus();
  }, [activeKey]);

  const search = (next: string) => { setQuery(next); dimensions.find((dimension) => dimension.key === activeKey)?.onSearch?.(next); };
  const open = (key: string) => { setQuery(""); dimensions.find((dimension) => dimension.key === key)?.onSearch?.(""); setActiveKey(key); };
  const back = () => { returnTo.current = activeKey; setActiveKey(null); };

  if (!active) {
    return (
      <div className="flex flex-col gap-2" role="group" aria-label="Filters">
        <ul className="flex flex-col">
          {dimensions.map((dimension) => {
            const set = isDimensionSet(dimension);
            return (
              <li key={dimension.key}>
                <Button
                  type="button"
                  variant="ghost"
                  className="w-full justify-start gap-2 px-2 font-normal"
                  ref={(el) => { if (el) rowRefs.current.set(dimension.key, el); else rowRefs.current.delete(dimension.key); }}
                  onClick={() => open(dimension.key)}
                  aria-label={`${dimension.label}: ${summarise(dimension)}`}
                >
                  <span>{dimension.label}</span>
                  <span
                    className={set ? "ms-auto truncate font-medium" : "ms-auto truncate text-muted-foreground"}
                    data-set={set || undefined}
                  >
                    {summarise(dimension)}
                  </span>
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
        {anySet ? (
          <>
            <Separator />
            <Button variant="link" size="sm" className="h-auto self-start p-0" onClick={onClearAll}>
              Clear selections
            </Button>
          </>
        ) : null}
      </div>
    );
  }

  const searchable = active.onSearch !== undefined || active.choices.length >= SEARCHABLE_FROM;
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? active.choices.filter((choice) => `${choice.label} ${choice.detail ?? ""}`.toLowerCase().includes(needle))
    : active.choices;
  const set = isDimensionSet(active);
  const lower = active.label.toLowerCase();
  const toggle = (id: string, checked: boolean) => {
    if (active.mode === "single") active.onChange([id]);
    else active.onChange(checked ? active.selected.filter((value) => value !== id) : [...active.selected, id]);
  };
  const clear = () => active.onChange(active.mode === "single" && active.emptyValue !== undefined ? [active.emptyValue] : []);

  return (
    <div className="flex flex-col gap-2" role="group" aria-label={`${active.label} filter`}>
      <div className="flex items-center gap-1">
        <Button
          ref={backRef}
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={back}
          aria-label="Back to all filters"
        >
          <ChevronLeft aria-hidden />
        </Button>
        <strong className="text-sm">{active.label}</strong>
        {set ? (
          <Button variant="link" size="sm" className="ms-auto h-auto p-0" onClick={clear}>
            Clear
          </Button>
        ) : null}
      </div>
      {searchable ? (
        <InputGroup>
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            ref={searchRef}
            type="search"
            value={query}
            placeholder={`Search ${lower}`}
            aria-label={`Search ${lower}`}
            onChange={(e) => search(e.target.value)}
          />
        </InputGroup>
      ) : null}
      <div
        ref={optionsRef}
        className="flex max-h-72 flex-col overflow-y-auto overscroll-contain"
        role="group"
        aria-label={`${active.label} choices`}
      >
        {active.choices.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">No {lower} in this result.</p>
        ) : visible.length === 0 ? (
          <p className="px-2 py-3 text-sm text-muted-foreground">No {lower} match “{query.trim()}”.</p>
        ) : active.mode === "single" ? (
          <RadioGroup
            value={active.selected[0] ?? null}
            onValueChange={(value) => { if (typeof value === "string") toggle(value, false); }}
          >
            {visible.map((choice) => (
              <Label key={choice.id} className={OPTION_ROW}>
                <RadioGroupItem value={choice.id} />
                <span>{choice.label}</span>
                {choice.detail ? <small className="text-muted-foreground">{choice.detail}</small> : null}
              </Label>
            ))}
          </RadioGroup>
        ) : (
          visible.map((choice) => {
            const checked = active.selected.includes(choice.id);
            return (
              <Label key={choice.id} className={OPTION_ROW}>
                <Checkbox checked={checked} onCheckedChange={() => toggle(choice.id, checked)} />
                <span>{choice.label}</span>
                {choice.detail ? <small className="text-muted-foreground">{choice.detail}</small> : null}
              </Label>
            );
          })
        )}
      </div>
    </div>
  );
}
