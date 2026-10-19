import { useMemo, useState, type ReactNode, type Ref } from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { CategoryPicker, type CategoryPickerGroup } from "@/components/CategoryPicker";
import { Plus, Wand2, X } from "lucide-react";

import { currencySymbol } from "@/lib/money";
import type { TransactionTag } from "@/lib/types";
import { DateField } from "@/components/DateField";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

/** The one transaction form, for logging and editing, so order and controls cannot drift. Callers own the values and what saving means. */

export type Direction = "out" | "in" | "transfer";

const DIRECTION_LABEL: Record<Direction, string> = { out: "Out", in: "In", transfer: "Transfer" };

const DIRECTION_ITEM = "h-6 rounded-xl px-2 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs";

export interface AccountOption {
  id: string;
  label: string;
}

export interface CategoryOption {
  id: string;
  name: string;
}

/** "Always use <category> for <payee>": relearn this payee's category. The logging form
 *  sets `pressed`, because there is no row to relearn from until it saves. */
export interface RememberAction {
  payeeName: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
}

export type TransactionFieldsShape =
  | {
      kind: "flow";
      payee: string;
      onPayeeChange: (value: string) => void;
      payeeOptions: string[];
      categoryId: string | null;
      onCategoryChange: (id: string | null) => void;
      categories: CategoryOption[];
      categoryGroups?: CategoryPickerGroup[];
      remember: RememberAction | null;
      accountId: string;
      onAccountChange: (id: string) => void;
      accounts: AccountOption[];
    }
  | {
      kind: "transfer";
      fromId: string;
      onFromChange: (id: string) => void;
      toId: string;
      onToChange: (id: string) => void;
      accounts: AccountOption[];
    }
  /** A stored transfer leg: its accounts are fixed, and edits reach both legs. */
  | { kind: "fixedTransfer"; from: string; to: string };

export interface TagsControl {
  available: TransactionTag[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  /** Creates the tag and resolves to it, or to null when the caller reported a failure. */
  onCreate: (name: string) => Promise<TransactionTag | null>;
  busy: boolean;
}

export interface TransactionFieldsProps {
  idPrefix: string;
  disabled?: boolean;
  amount: string;
  amountRef?: Ref<HTMLInputElement>;
  onAmountChange: (value: string) => void;
  onAmountBlur?: () => void;
  amountInvalid?: boolean;
  amountDescribedBy?: string;
  direction: Direction;
  onDirectionChange: (direction: Direction) => void;
  directions: readonly Direction[];
  date: string;
  onDateChange: (value: string) => void;
  /** The server's reason it refused the date, shown under the field. */
  dateError?: string | null;
  shape: TransactionFieldsShape;
  locked?: ReactNode;
  notes: string;
  onNotesChange: (value: string) => void;
  tags: TagsControl;
}

export function ReadOnlyFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-sm">{children}</dd>
    </div>
  );
}

export function TransactionFields(props: TransactionFieldsProps) {
  const { idPrefix, disabled, shape, locked } = props;
  return (
    <FieldGroup data-slot="transaction-fields" className="gap-4">
      {locked ?? (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <AmountField {...props} />
            {shape.kind === "flow" ? <Field>
              <FieldLabel htmlFor={`${idPrefix}-payee`}>Payee</FieldLabel>
              <PayeeCombobox id={`${idPrefix}-payee`} value={shape.payee} onChange={shape.onPayeeChange}
                options={shape.payeeOptions} disabled={disabled} />
            </Field> : null}
          </div>
          {shape.kind === "flow" ? <FlowFields idPrefix={idPrefix} disabled={disabled} shape={shape} /> : null}
          {shape.kind === "transfer" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <AccountSelect id={`${idPrefix}-account`} label="From" value={shape.fromId} onChange={shape.onFromChange}
                accounts={shape.accounts} disabled={disabled} />
              <AccountSelect id={`${idPrefix}-transfer-account`} label="To" value={shape.toId} onChange={shape.onToChange}
                accounts={shape.accounts.filter((account) => account.id !== shape.fromId)} disabled={disabled} />
            </div>
          ) : null}
          {shape.kind === "fixedTransfer" ? (
            <div className="flex flex-col gap-2">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                <ReadOnlyFact label="From">{shape.from}</ReadOnlyFact>
                <ReadOnlyFact label="To">{shape.to}</ReadOnlyFact>
              </dl>
              <p className="text-xs text-muted-foreground">Changes apply to both sides.</p>
            </div>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-date`}>Date</FieldLabel>
            <DateField id={`${idPrefix}-date`} value={props.date} disabled={disabled} onValueChange={props.onDateChange} required />
            {props.dateError ? <FieldError id={`${idPrefix}-date-error`}>{props.dateError}</FieldError> : null}
          </Field>
        </>
      )}
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-notes`}>Notes</FieldLabel>
        <Textarea
          id={`${idPrefix}-notes`}
          value={props.notes}
          disabled={disabled}
          onChange={(event) => props.onNotesChange(event.target.value)}
          placeholder="Add a note"
          className="min-h-14"
        />
      </Field>
      <TagsField control={props.tags} disabled={disabled} />
    </FieldGroup>
  );
}

function AmountField({
  idPrefix,
  disabled,
  amount,
  amountRef,
  onAmountChange,
  onAmountBlur,
  amountInvalid,
  amountDescribedBy,
  direction,
  onDirectionChange,
  directions,
}: TransactionFieldsProps) {
  return (
    <Field>
      <FieldLabel htmlFor={`${idPrefix}-amount`}>Amount</FieldLabel>
      <InputGroup data-disabled={disabled || undefined}>
        <InputGroupInput
          ref={amountRef}
          id={`${idPrefix}-amount`}
          type="text"
          inputMode="decimal"
          placeholder="0.00"
          value={amount}
          disabled={disabled}
          aria-invalid={amountInvalid || undefined}
          aria-describedby={amountDescribedBy}
          onChange={(event) => onAmountChange(event.target.value)}
          onBlur={onAmountBlur}
          className="min-w-[140px] tabular-nums"
        />
        <InputGroupAddon>
          <InputGroupText>{currencySymbol()}</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
      <DirectionToggle direction={direction} onDirectionChange={onDirectionChange} directions={directions} disabled={disabled} />
    </Field>
  );
}

export function DirectionToggle({
  direction,
  onDirectionChange,
  directions,
  disabled,
}: {
  direction: Direction;
  onDirectionChange: (direction: Direction) => void;
  directions: readonly Direction[];
  disabled?: boolean;
}) {
  return (
    <ToggleGroup
      aria-label="Direction"
      size="sm"
      spacing={1}
      value={[direction]}
      onValueChange={(next) => {
        const chosen = directions.find((item) => item === next[0]);
        if (chosen) onDirectionChange(chosen);
      }}
    >
      {directions.map((item) => (
        <ToggleGroupItem key={item} value={item} disabled={disabled} aria-pressed={direction === item} className={DIRECTION_ITEM}>
          {DIRECTION_LABEL[item]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function FlowFields({
  idPrefix,
  disabled,
  shape,
}: {
  idPrefix: string;
  disabled?: boolean;
  shape: Extract<TransactionFieldsShape, { kind: "flow" }>;
}) {
  const { remember } = shape;
  const rememberCategory = shape.categories.find((category) => category.id === shape.categoryId)?.name ?? null;
  const groups = shape.categoryGroups ?? [{ group: "Categories", categories: shape.categories }];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-category`}>Category</FieldLabel>
        <CategoryPicker id={`${idPrefix}-category`} value={shape.categoryId} groups={groups}
          disabled={disabled} onChange={shape.onCategoryChange} />
        {remember ? (
          <FieldDescription>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="-ml-2 max-w-full text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
              aria-pressed={remember.pressed}
              disabled={remember.disabled}
              onClick={remember.onClick}
            >
              <Wand2 data-icon="inline-start" aria-hidden="true" />
              <span className="truncate">Always use {rememberCategory ?? "this category"} for {remember.payeeName}</span>
            </Button>
          </FieldDescription>
        ) : null}
      </Field>
      <AccountSelect id={`${idPrefix}-account`} label="Account" value={shape.accountId} onChange={shape.onAccountChange}
        accounts={shape.accounts} disabled={disabled} />
    </div>
  );
}

export function AccountSelect({
  id,
  label,
  value,
  onChange,
  accounts,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (id: string) => void;
  accounts: AccountOption[];
  disabled?: boolean;
}) {
  // The placeholder is the `{ value: null }` entry rather than a trigger prop.
  const items = useMemo(
    () => [{ label: "Choose an account", value: null }, ...accounts.map((account) => ({ label: account.label, value: account.id }))],
    [accounts],
  );
  return (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Select items={items} value={value || null} disabled={disabled} onValueChange={(next) => onChange(next === null ? "" : String(next))}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {accounts.map((account) => (
              <SelectItem key={account.id} value={account.id}>
                {account.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

/** Free-text payee field with a suggestion list drawn from existing payees.
    Typing records any value; the popover offers matching names and stays out
    of the way once the text is an exact match. */
export function PayeeCombobox({
  id,
  value,
  onChange,
  options,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const q = value.trim().toLowerCase();

  const suggestions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const name of options) {
      const n = name.trim();
      if (!n) continue;
      const key = n.toLowerCase();
      if (seen.has(key) || key === q) continue;
      if (q && !key.includes(q)) continue;
      seen.add(key);
      out.push(n);
      if (out.length >= 8) break;
    }
    return out;
  }, [options, q]);

  return (
    <Autocomplete.Root items={suggestions} filter={null} value={value} onValueChange={onChange}
      open={open && suggestions.length > 0} onOpenChange={setOpen} openOnInputClick={false}>
      <Autocomplete.Input id={id} disabled={disabled} autoComplete="off"
        placeholder="Merchant or person" render={<Input />} />
      <Autocomplete.Portal>
        <Autocomplete.Positioner sideOffset={4} className="isolate z-50 outline-none">
          <Autocomplete.Popup className="w-(--anchor-width) rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
            <Autocomplete.List aria-label="Payee suggestions" className="max-h-64 overflow-y-auto">
              {(name: string) => <Autocomplete.Item key={name} value={name}
                className="truncate rounded-md px-2 py-1.5 text-sm outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground">
                {name}
              </Autocomplete.Item>}
            </Autocomplete.List>
          </Autocomplete.Popup>
        </Autocomplete.Positioner>
      </Autocomplete.Portal>
    </Autocomplete.Root>
  );
}

function TagsField({ control, disabled }: { control: TagsControl; disabled?: boolean }) {
  const { available, selectedIds, onChange, busy } = control;
  const inactive = busy || disabled;
  return (
    <Field>
      <FieldTitle>Tags</FieldTitle>
      <div role="group" aria-label="Tags" className="flex flex-wrap items-center gap-1.5">
        {available.filter((tag) => selectedIds.includes(tag.id)).map((tag) => (
          <Button
            key={tag.id}
            type="button"
            size="xs"
            variant="secondary"
            disabled={inactive}
            aria-label={`Remove tag ${tag.name}`}
            onClick={() => onChange(selectedIds.filter((id) => id !== tag.id))}
          >
            {tag.name}
            <X data-icon="inline-end" aria-hidden="true" />
          </Button>
        ))}
        <TagPicker control={control} disabled={disabled} />
      </div>
    </Field>
  );
}

/** Find, attach or create one tag. The row editor and the detail form share it. */
export function TagPicker({
  control,
  disabled,
  label = "Add tag",
  ariaLabel,
  triggerClassName,
  onOpenChange,
}: {
  control: TagsControl;
  disabled?: boolean;
  label?: string;
  ariaLabel?: string;
  triggerClassName?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const { available, selectedIds, onChange, onCreate, busy } = control;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const name = query.trim();
  const inactive = busy || disabled;
  const setOpen = (next: boolean) => {
    setPickerOpen(next);
    if (!next) setQuery("");
    onOpenChange?.(next);
  };

  const createAndAttach = async () => {
    if (!name || inactive) return;
    setOpen(false);
    const tag = await onCreate(name);
    if (tag) onChange([...new Set([...selectedIds, tag.id])]);
  };

  return (
    <Popover open={pickerOpen} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button type="button" size="xs" variant="outline" disabled={inactive} aria-label={ariaLabel} className={triggerClassName} />}>
        <Plus data-icon="inline-start" aria-hidden="true" />
        {label}
      </PopoverTrigger>
      <PopoverContent className="w-56 p-0" align="start">
        <Command>
          <CommandInput placeholder="Find or create a tag" aria-label="Tag name" value={query} onValueChange={setQuery} />
          <CommandList>
            <CommandEmpty>No tags.</CommandEmpty>
            <CommandGroup>
              {available.filter((tag) => !selectedIds.includes(tag.id)).map((tag) => (
                <CommandItem
                  key={tag.id}
                  value={tag.name}
                  onSelect={() => { onChange([...selectedIds, tag.id]); setOpen(false); }}
                >
                  {tag.name}
                </CommandItem>
              ))}
              {name && !available.some((tag) => tag.name.toLowerCase() === name.toLowerCase()) ? (
                <CommandItem value={`create ${name}`} onSelect={() => void createAndAttach()}>
                  <Plus aria-hidden="true" />
                  Create “{name}”
                </CommandItem>
              ) : null}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
