import { useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { Badge } from "@/components/ui/badge";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { AmountPreview } from "@/components/AmountPreview";
import { CategoryPicker, type CategoryPickerGroup } from "@/components/CategoryPicker";

import { amountPlaceholder, currencySymbol } from "@/lib/money";
import type { TagDraft } from "@/lib/tags";
import { DateField } from "@/components/DateField";
import { TagsInput } from "@/components/TagsInput";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export type Direction = "out" | "in" | "transfer";

const DIRECTION_LABEL: Record<Direction, string> = { out: "Out", in: "In", transfer: "Transfer" };


export interface AccountOption {
  id: string;
  label: string;
}

export interface CategoryOption {
  id: string;
  name: string;
}

export type TransactionFieldsShape =
  | {
      kind: "flow";
      payee: string;
      onPayeeChange: (value: string) => void;
      payeeOptions: string[];
      categoryId: string | null;
      onCategoryChange: (id: string | null) => void;
      categoryRemembered?: boolean;
      /** Under the category. */
      categoryNote?: ReactNode;
      categories: CategoryOption[];
      categoryGroups?: CategoryPickerGroup[];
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

export interface TransactionFieldsProps {
  idPrefix: string;
  disabled?: boolean;
  amount: string;
  amountRef?: Ref<HTMLInputElement>;
  onAmountChange: (value: string) => void;
  amountError?: string | null;
  direction: Direction;
  onDirectionChange: (direction: Direction) => void;
  directions: readonly Direction[];
  date: string;
  onDateChange: (value: string) => void;
  dateError?: string | null;
  shape: TransactionFieldsShape;
  notes: string;
  onNotesChange: (value: string) => void;
  tags: TagDraft;
  onTagsChange: (value: TagDraft) => void;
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
  const { idPrefix, disabled, shape } = props;
  return (
    <FieldGroup data-slot="transaction-fields" className="gap-4">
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
        <DateField id={`${idPrefix}-date`} value={props.date} disabled={disabled} onValueChange={props.onDateChange} error={props.dateError} required />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-notes`}>Notes</FieldLabel>
        <Textarea
          id={`${idPrefix}-notes`}
          value={props.notes}
          disabled={disabled}
          onChange={(event) => props.onNotesChange(event.target.value)}
          placeholder="Add a note"
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-tags`}>Tags</FieldLabel>
        <TagsInput id={`${idPrefix}-tags`} value={props.tags} onChange={props.onTagsChange} disabled={disabled} />
      </Field>
    </FieldGroup>
  );
}

function AmountField({
  idPrefix,
  disabled,
  amount,
  amountRef,
  onAmountChange,
  amountError,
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
          placeholder={amountPlaceholder()}
          value={amount}
          disabled={disabled}
          aria-invalid={amountError ? true : undefined}
          aria-describedby={amountError ? `${idPrefix}-amount-error` : undefined}
          onChange={(event) => onAmountChange(event.target.value)}
          className="min-w-[140px] tabular-nums"
        />
        <InputGroupAddon>
          <InputGroupText>{currencySymbol()}</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
      <AmountPreview value={amount} />
      <FieldError id={`${idPrefix}-amount-error`}>{amountError}</FieldError>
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
      variant="segment"
      size="sm"
      spacing={1}
      value={[direction]}
      onValueChange={(next) => {
        const chosen = directions.find((item) => item === next[0]);
        if (chosen) onDirectionChange(chosen);
      }}
    >
      {directions.map((item) => (
        <ToggleGroupItem key={item} value={item} disabled={disabled} aria-pressed={direction === item}>
          {DIRECTION_LABEL[item]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** `remembered` names the category when it is the payee's last one and not the person's choice. */
export function CategoryLabel({ htmlFor, remembered }: { htmlFor: string; remembered?: string }) {
  return (
    <div className="flex items-center gap-2">
      <FieldLabel htmlFor={htmlFor}>Category</FieldLabel>
      <span role="status" className="-my-1 flex">{remembered ? <Badge variant="soft-in"><span className="sr-only">Category {remembered}: </span>Remembered</Badge> : null}</span>
    </div>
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
  const groups = shape.categoryGroups ?? [{ group: "Categories", categories: shape.categories }];
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field>
        <CategoryLabel htmlFor={`${idPrefix}-category`} remembered={shape.categoryRemembered ? groups.flatMap((group) => group.categories).find((category) => category.id === shape.categoryId)?.name : undefined} />
        <CategoryPicker id={`${idPrefix}-category`} value={shape.categoryId} groups={groups}
          label={shape.categories.find((category) => category.id === shape.categoryId)?.name}
          disabled={disabled} onChange={shape.onCategoryChange} />
        {shape.categoryNote}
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

export function PayeeCombobox({
  id,
  value,
  onChange,
  options,
  disabled,
  placeholder = "Merchant or person",
  listLabel = "Payee suggestions",
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
  disabled?: boolean;
  placeholder?: string;
  listLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const highlighted = useRef(false);
  const q = value.trim().toLowerCase();

  // Enter takes the first name, so that is one that starts with what is typed, or else exactly what is typed.
  const suggestions = useMemo(() => {
    const names = new Map<string, string>();
    for (const option of options) {
      const name = option.trim();
      const key = name.toLowerCase();
      if (name && key.includes(q) && !names.has(key)) names.set(key, name);
    }
    const typed = names.get(q) ?? value.trim();
    names.delete(q);
    const starting = [...names].filter(([key]) => key.startsWith(q)).map(([, name]) => name);
    const containing = [...names].filter(([key]) => !key.startsWith(q)).map(([, name]) => name);
    const known = options.some((name) => name.trim().toLowerCase() === q);
    const found = [...starting, ...containing].slice(0, 8);
    return found.length && q && (known || !starting.length) ? [typed, ...found] : found;
  }, [options, q, value]);

  const listed = open && suggestions.length > 0;

  return (
    <Autocomplete.Root items={suggestions} filter={null} value={value} onValueChange={onChange}
      autoHighlight onItemHighlighted={(item) => { highlighted.current = item !== undefined; }}
      open={listed} onOpenChange={setOpen} openOnInputClick={false}>
      <Autocomplete.Input id={id} disabled={disabled} autoComplete="off"
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !listed || highlighted.current || event.nativeEvent.isComposing) return;
          event.preventDefault();
          setOpen(false);
        }}
        placeholder={placeholder} render={<Input />} />
      <Autocomplete.Portal>
        <Autocomplete.Positioner sideOffset={4} className="isolate z-overlay">
          <Autocomplete.Popup className="w-(--anchor-width) rounded-xl border bg-popover p-1 text-popover-foreground shadow-md">
            <Autocomplete.List aria-label={listLabel} className="max-h-[min(16rem,var(--available-height))] overflow-y-auto overscroll-contain">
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
