import { useMemo, useState, type ReactElement } from "react";
import { Link } from "react-router";
import { Check } from "lucide-react";
import { type CategoryStatus, useBudgetPlan } from "@/api/budget";
import { useHouseholdToday } from "@/api/householdToday";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fmtCentsSigned } from "@/lib/money";
import { cn } from "@/lib/utils";

const STATUS_TONE: Record<CategoryStatus, string> = {
  overspent: "text-destructive",
  overspent_card: "text-destructive",
  underfunded: "text-warning",
  funded: "text-positive",
  empty: "text-muted-foreground",
};

/** This month's Available per envelope, read from the plan only while the
 *  picker is open. Income categories are not envelopes and have none. */
function useAvailable(open: boolean) {
  const today = useHouseholdToday(open);
  const plan = useBudgetPlan(today.month ?? "", open && today.month !== null);
  return useMemo(() => new Map((plan.data?.groups ?? []).flatMap((group) => group.categories)
    .map((category) => [category.categoryId, category])), [plan.data]);
}

export interface CategoryPickerGroup {
  group: string;
  categories: { id: string; name: string }[];
}

export function CategoryPicker({ id, value, groups, onChange, disabled, trigger, label }: {
  id?: string;
  value: string | null;
  groups: CategoryPickerGroup[];
  onChange: (id: string | null) => void;
  disabled?: boolean;
  trigger?: ReactElement;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const available = useAvailable(open);
  const all = groups.flatMap((group) => group.categories);
  const name = all.find((category) => category.id === value)?.name;
  function choose(next: string | null) {
    setOpen(false);
    onChange(next);
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger id={id} disabled={disabled}
        render={trigger ?? <Button type="button" variant="outline" className="w-full justify-start font-normal" />}>
        {label ?? name ?? "Uncategorised"}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command label="Find category" filter={(value, search, keywords) => [value, ...(keywords ?? [])].join(" ").toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0}>
          <CommandInput placeholder="Set category…" aria-label="Find category" autoFocus />
          <CommandList>
            {all.length > 0 ? <CommandEmpty>No category found.</CommandEmpty> : null}
            <CommandGroup>
              <CommandItem value="Uncategorised" onSelect={() => choose(null)}>
                Uncategorised{value === null ? <Check className="ms-auto" /> : null}
              </CommandItem>
            </CommandGroup>
            {groups.map((group) => (
              <CommandGroup key={group.group} heading={group.group}>
                {group.categories.map((category) => {
                  const envelope = available.get(category.id);
                  return (
                    <CommandItem key={category.id} value={category.id} keywords={[category.name, group.group]} onSelect={() => choose(category.id)}>
                      <span className="min-w-0 flex-1 truncate">{category.name}</span>
                      {envelope ? (
                        <span data-slot="category-available" className={cn("shrink-0 text-xs tabular-nums", STATUS_TONE[envelope.status])}>
                          {fmtCentsSigned(envelope.availableCents)}
                        </span>
                      ) : null}
                      {value === category.id ? <Check /> : null}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
          </CommandList>
          {/* Categories are made in Plan, so an empty ledger says where to go. */}
          {all.length === 0 ? (
            <p data-slot="category-empty" className="border-t px-3 py-3 text-sm text-muted-foreground">
              No categories yet.{" "}
              <Link to="/budget" onClick={() => setOpen(false)} className="focus-ring rounded-sm font-medium text-foreground underline underline-offset-4">
                Set them up in Plan.
              </Link>
            </p>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
