import { useState, type ReactElement } from "react";
import { Link } from "react-router";
import { Check } from "lucide-react";
import type { CategoryStatus } from "@/api/budget";
import { useBootstrap } from "@/api/ledger";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { fmtCents } from "@/lib/money";
import { cn } from "cn";

const STATUS_TONE: Record<CategoryStatus, string> = {
  overspent: "text-destructive",
  overspent_card: "text-destructive",
  underfunded: "text-warning",
  funded: "text-positive",
  empty: "text-muted-foreground",
};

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
  /** Comes with its own name. Without one, the button is called "Category: " and the choice. */
  trigger?: ReactElement;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const hasCategories = groups.some((group) => group.categories.length > 0);
  const name = label ?? groups.flatMap((group) => group.categories).find((category) => category.id === value)?.name ?? "Uncategorised";
  function choose(next: string | null) {
    setOpen(false);
    onChange(next);
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger id={id} disabled={disabled}
        render={trigger ?? <Button type="button" variant="field" aria-label={`Category: ${name}`} className="w-full justify-start" />}>
        {name}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0">
        <Command className="min-h-0" label="Find category" filter={(value: string, search: string, keywords?: string[]) => [value, ...(keywords ?? [])].join(" ").toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0}>
          <CommandInput placeholder="Set category…" aria-label="Find category" autoFocus />
          <CommandList>
            {hasCategories ? <CommandEmpty>No category found.</CommandEmpty> : null}
            <CommandGroup>
              <CommandItem value="Uncategorised" onSelect={() => choose(null)}>
                Uncategorised{value === null ? <Check className="ms-auto" /> : null}
              </CommandItem>
            </CommandGroup>
            <CategoryOptions groups={groups} value={value} choose={choose} />
          </CommandList>
          {!hasCategories ? (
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

function CategoryOptions({ groups, value, choose }: {
  groups: CategoryPickerGroup[];
  value: string | null;
  choose: (id: string | null) => void;
}) {
  const { data } = useBootstrap();
  const available = new Map(data?.budget.groups.flatMap((group) => group.categories)
    .map((category) => [category.categoryId, category]));
  return groups.map((group) => (
    <CommandGroup key={group.group} heading={group.group}>
      {group.categories.map((category) => {
        const envelope = available.get(category.id);
        return (
          <CommandItem key={category.id} value={category.id} keywords={[category.name, group.group]} onSelect={() => choose(category.id)}>
            <span className="min-w-0 flex-1 truncate">{category.name}</span>
            {envelope ? (
              <span data-slot="category-available" className={cn("shrink-0 text-xs tabular-nums", STATUS_TONE[envelope.status])}>
                {fmtCents(envelope.availableCents)}
              </span>
            ) : null}
            {value === category.id ? <Check /> : null}
          </CommandItem>
        );
      })}
    </CommandGroup>
  ));
}
